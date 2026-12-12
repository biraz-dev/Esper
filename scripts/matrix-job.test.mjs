import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Matrix's live preview, worker side (src/matrix-job.ts): the form a job
// describes, meshed, classified and split into the best two blocks, with the
// areas they leave and the labels the display reads.
const { executeMatrixJob, groupAreas, labelGrid, nearestGrid, paintedPulls, seamCuts, BORDER, OVERPAINTED, EDGE_PLAIN, EDGE_LOW } = await load('matrix-job');
const { neighbours } = await load('matrix-pieces');
const { STATE } = await load('matrix-release');
const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const wasm = async () => (await WebAssembly.instantiate(bytes)).instance.exports;

const shape = (id, kind, matrix, operation = 'union') => ({ id, kind, matrix: matrix.toArray(),
  parameters: { blend: 0, operation, ...(operation === 'subtract' ? { hardCut: true } : {}) } });
const ball = () => shape('a-ball', 'sdf-sphere', new THREE.Matrix4().makeScale(20, 20, 20));
// A blind hole 6 mm across, 30 mm deep, along x from the ball's +x side;
// along z from its top. (The cylinder primitive runs along y: 2 tall, 0.75 across.)
const holeX = () => shape('b-hole-x', 'sdf-cylinder', new THREE.Matrix4().makeRotationZ(Math.PI / 2)
  .premultiply(new THREE.Matrix4().makeScale(1, 1, 1)).multiply(new THREE.Matrix4().makeScale(4, 15, 4)).setPosition(20, 0, 0), 'subtract');
const holeZ = () => shape('c-hole-z', 'sdf-cylinder', new THREE.Matrix4().makeRotationX(Math.PI / 2)
  .multiply(new THREE.Matrix4().makeScale(4, 15, 4)).setPosition(0, 0, 20), 'subtract');
const job = (objects, pass = 'rough') => ({ objects, settings: { resolution: 2, decimation: 0 }, indexed: false, quality: 'export',
  matrix: { pass, millimetre: 1 } });
const along = (pulls, axis) => Math.abs(pulls[axis]) > .99 && Math.abs(pulls[axis + 3]) > .99 && pulls[axis] * pulls[axis + 3] < 0;

test('a ball: two halves release it all, and the labels cover its surface', async () => {
  const r = await executeMatrixJob(await wasm(), undefined, job([ball()])), halves = r.arrangements[0];
  assert.equal(r.rough, true);
  // (What the check lets pass, in the scene's units, goes with the answer: 0.3 mm. The display's own ray along a
  // pull holds to the same: sdf-raymarch.ts matrixHeld.)
  assert.ok(Math.abs(r.allowance - .3) < 1e-12, `allowance ${r.allowance}`);
  assert.equal(halves.counts.trapped + halves.counts.tolerated, 0, JSON.stringify(halves.counts));
  assert.deepEqual(halves.areas, []);
  // Two blocks are the fewest, for every budget.
  assert.equal(r.fewest, 2); assert.equal(r.arrangements.length, 1);
  assert.deepEqual(r.byBudget.slice(2), new Array(11).fill(0));
  // The two pulls are opposite.
  const [a, b] = [halves.pulls.slice(0, 3), halves.pulls.slice(3)];
  assert(Math.abs(a[0] + b[0]) + Math.abs(a[1] + b[1]) + Math.abs(a[2] + b[2]) < 1e-6);
  // A label in the cell at a point of the surface; none at the middle.
  const at = p => halves.grid[[0, 1, 2].map(k => Math.floor((p[k] - r.origin[k]) / r.cell)).reduce((s, c, k) => k === 0 ? c : k === 1 ? s + r.dims[0] * c : s + r.dims[0] * r.dims[1] * c, 0)];
  assert.notEqual(at([0, 0, 20]), 255);
  assert.equal(at([0, 0, 0]), 255);
  // Where the two halves meet, and only near there, the labels carry the border mark (the cells the display works
  // the border out in): a cell with a neighbour of the other piece is marked, and a marked cell has a cell of
  // the other piece within two of it.
  const [w, h, d] = r.dims, grid = halves.grid, steps = [1, -1, w, -w, w * h, -w * h];
  let marked = 0, labelled = 0;
  for (let z = 2; z < d - 2; z++) for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const c = x + w * (y + h * z), label = grid[c];
    if (label === 255) continue;
    labelled++;
    const other = step => grid[c + step] !== 255 && (grid[c + step] & 15) !== (label & 15);
    const meets = steps.some(other);
    if (meets) assert(label >= BORDER, `cell ${x},${y},${z}: label ${label}`);
    if (label >= BORDER) {
      let near = false;
      for (let dz = -2; dz <= 2 && !near; dz++) for (let dy = -2; dy <= 2 && !near; dy++) for (let dx = -2; dx <= 2 && !near; dx++) near = other(dx + w * (dy + h * dz));
      assert(near, `cell ${x},${y},${z}: marked far from the border`);
    }
    if (meets) marked++;
  }
  // Each half seen along its pull: the ball's width both ways, half of it deep, down to no draft at the parting,
  // and nothing held back.
  for (const shape of halves.shapes) {
    assert(shape.across.every(v => v > 37 && v < 40.5), `across ${shape.across}`);
    assert(shape.depth > 17 && shape.depth < 21, `depth ${shape.depth}`);
    assert(shape.draft > -3 && shape.draft < 8, `draft ${shape.draft}`);
    assert.equal(shape.held, 0);
  }
  // A ring round the ball, two cells wide in a band five cells thick: a small part of the labelled cells.
  assert(marked > 100 && marked < labelled * .12, `${marked} of ${labelled} cells marked`);
});

test('a ball with one blind hole splits along the hole, and nothing is trapped', async () => {
  const r = await executeMatrixJob(await wasm(), undefined, job([ball(), holeX()])), halves = r.arrangements[0];
  assert(along(halves.pulls, 0), `pulls ${halves.pulls.map(v => v.toFixed(2))}`);
  assert.equal(halves.counts.trapped, 0, JSON.stringify(halves.counts));
  assert.equal(r.fewest, 2);
});

test('a ball with two holes at right angles: two blocks leave one of them trapped, and say how deep', async () => {
  const r = await executeMatrixJob(await wasm(), undefined, job([ball(), holeX(), holeZ()], 'fine')), halves = r.arrangements[0];
  assert.equal(r.rough, false);
  assert(halves.counts.trapped > 0, JSON.stringify(halves.counts));
  const trapped = halves.areas.filter(area => area.state === STATE.trapped);
  assert(trapped.length >= 1, JSON.stringify(r.areas));
  // Pulled across a hole 15 mm deep, its bottom must move most of that depth
  // sideways to come clear: the overlap is between the hole's width and its depth.
  assert(trapped[0].overlap > 3 && trapped[0].overlap < 16, `overlap ${trapped[0].overlap}`);
  // The trapped area is inside one of the holes: near the x axis or the z axis.
  const [x, y, z] = trapped[0].centre;
  assert(Math.abs(y) < 4 && (Math.abs(z) < 4 || Math.abs(x) < 4), `centre ${trapped[0].centre}`);
  // More pieces: a third, pulled along the other hole, leaves nothing trapped.
  assert.equal(r.fewest, 3, `fewest ${r.fewest}`);
  const best = r.arrangements[r.byBudget[3]];
  assert.equal(best.pieces, 3); assert.equal(best.counts.trapped, 0, JSON.stringify(best.counts));
  // The third piece's pull runs along the hole that two blocks left trapped.
  const third = [0, 1, 2].map(k => [best.pulls.slice(k * 3, k * 3 + 3), best.centres.slice(k * 3, k * 3 + 3)]);
  const hole = trapped[0].centre, inHole = third.find(([, c]) => Math.hypot(c[0] - hole[0], c[1] - hole[1], c[2] - hole[2]) < 12);
  assert(inHole, `centres ${best.centres.map(v => v.toFixed(1))}`);
  const axis = Math.abs(hole[0]) > Math.abs(hole[2]) ? 0 : 2;
  assert(Math.abs(inHole[0][axis]) > .9, `pull ${inHole[0].map(v => v.toFixed(2))}`);
  // A larger budget is never worse, and two pieces are the two blocks.
  assert.equal(r.byBudget[2], 0);
  for (let budget = 3; budget <= 12; budget++) assert(r.arrangements[r.byBudget[budget]].counts.trapped <= r.arrangements[r.byBudget[budget - 1]].counts.trapped);
});

test('a cube bent by a Field: its field prepared once for the pass, so the pass takes seconds, not minutes', { timeout: 120_000 }, async () => {
  const { instantiateVolumeKernel } = await load('volume-wasi');
  const { createVolumeKernel } = await load('volume-kernel');
  const nano = createVolumeKernel(await instantiateVolumeKernel(bytes));
  const cube = { id: 'a-cube', kind: 'sdf-cube', matrix: new THREE.Matrix4().makeScale(20, 20, 20).toArray(), parameters: { blend: 0, operation: 'union' },
    deformation: [{ id: 'f', kind: 'field', matrix: new THREE.Matrix4().makeScale(20, 20, 20).toArray(),
      data: { radius: 1.1, strength: 1, translation: [0, .35, 0], rotation: [0, 30, 0], scale: [1, 1, 1] } }] };
  const started = performance.now();
  const r = await executeMatrixJob(await wasm(), nano, job([cube]));
  // (Asked afresh for every batch of points, it ran for over ten minutes.)
  assert(performance.now() - started < 60_000, `${performance.now() - started} ms`);
  assert(r.points > 1000 && r.arrangements[0].counts.clear > r.points / 2, JSON.stringify(r.arrangements[0].counts));
});

test('pulls the user turned are kept: a parting they set is the two blocks; a piece pull they set is the third piece; one that frees nothing takes no surface', async () => {
  const pinned = (pins, objects = [ball(), holeX(), holeZ()]) => executeMatrixJob(null ?? wasmNow, undefined, { ...job(objects, 'fine'), matrix: { pass: 'fine', millimetre: 1, pins } });
  // The parting set along y: neither hole is released by the halves; Matrix adds a piece for each.
  let wasmNow = await wasm();
  const turned = await pinned({ parting: [0, 1, 0], pieces: [] });
  const halves = turned.arrangements[0];
  assert.deepEqual(halves.roles, [0, 1]); assert.equal(turned.parted, true);
  assert.deepEqual(halves.pulls.map(v => Math.round(v * 1e6) / 1e6 + 0), [0, 1, 0, 0, -1, 0]);
  assert(halves.counts.trapped > 0);
  assert.equal(turned.fewest, 4, `fewest ${turned.fewest}`);
  assert.deepEqual(turned.arrangements[turned.byBudget[4]].roles, [0, 1, -1, -1]);
  // The parting along x and a piece pull along z, the other hole's own line: three pieces, the third the user's.
  wasmNow = await wasm();
  const piece = await pinned({ parting: [1, 0, 0], pieces: [{ direction: [0, 0, 1], anchor: [0, 0, 20] }] });
  assert.equal(piece.fewest, 3);
  const three = piece.arrangements[piece.byBudget[3]];
  assert.deepEqual(three.roles, [0, 1, 2]);
  assert.deepEqual(three.pulls.slice(6).map(v => Math.round(v * 1e6) / 1e6 + 0), [0, 0, 1]);
  assert.equal(three.counts.trapped, 0);
  // A piece pull that frees nothing the halves do not (straight down): it takes no surface, and Matrix's own third piece does the work.
  wasmNow = await wasm();
  const idle = await pinned({ parting: [1, 0, 0], pieces: [{ direction: [0, -1, 0], anchor: [0, -20, 0] }] });
  assert.equal(idle.fewest, 3);
  assert.deepEqual(idle.arrangements[idle.byBudget[3]].roles, [0, 1, -1]);
  // A piece pull tilted 20 degrees off the hole's line frees only part of it: it is kept as the third piece, and the
  // rest of the hole, too small to make a piece of its own (under 15 mm square), stays trapped and is said so.
  wasmNow = await wasm();
  const tilt = 20 * Math.PI / 180;
  const part = await pinned({ parting: [1, 0, 0], pieces: [{ direction: [0, Math.sin(tilt), Math.cos(tilt)], anchor: [0, 0, 20] }] });
  const within3 = part.arrangements[part.byBudget[3]];
  assert.deepEqual(within3.roles, [0, 1, 2], `roles ${within3.roles}`);
  assert(within3.counts.trapped > 0 && within3.counts.trapped < part.arrangements[0].counts.trapped, JSON.stringify(within3.counts));
  assert.equal(part.fewest, null);
  assert.deepEqual(part.arrangements[part.byBudget[12]].roles, [0, 1, 2], 'no budget joins the user\'s piece away');
});

test('a pass no longer wanted stops', async () => {
  let asked = 0;
  await assert.rejects(executeMatrixJob(await wasm(), undefined, job([ball()], 'fine'), () => ++asked < 3));
});

test('areas join nearby points; labels take the nearest point', () => {
  // Six points in a row: two loose groups of trapped and tolerated, two released.
  const points = new Float32Array(6 * 6);
  [0, 1, 10, 11, 30, 31].forEach((x, i) => { points[i * 6] = x; points[i * 6 + 5] = 1; });
  const state = Uint8Array.from([STATE.trapped, STATE.tolerated, STATE.clear, STATE.clear, STATE.tolerated, STATE.tolerated]);
  const overlap = Float32Array.from([2, .1, 0, 0, .2, .25]);
  const areas = groupAreas(points, state, overlap, 2.5);
  assert.equal(areas.length, 2);
  const first = areas.find(area => area.centre[0] < 5), second = areas.find(area => area.centre[0] > 20);
  assert.equal(first.state, STATE.trapped); assert.equal(first.overlap, 2); assert.equal(first.points, 2);
  assert.equal(second.state, STATE.tolerated);
  const grid = labelGrid(points, Uint8Array.from([0, 0, 1, 1, 0, 0]), state, 1, [0, 0, 0], [31, 0, 0]);
  const at = x => grid.grid[Math.floor((x - grid.origin[0]) / grid.cell) + grid.dims[0] * (Math.floor(-grid.origin[1] / grid.cell) + grid.dims[1] * Math.floor(-grid.origin[2] / grid.cell))];
  // (Without the border mark: these two cells may lie where two pieces meet.)
  assert.equal(at(10.2) & ~BORDER, (STATE.clear << 4) | 1);
  assert.equal(at(0.2) & ~BORDER, (STATE.trapped << 4) | 0);
});

test('the border mark runs where two pieces meet along a surface, not between the two sides of a thin wall', () => {
  // A sheet of points facing up, and under it (a cell and a half below) a sheet facing down: a thin wall.
  const sheet = (z, nz) => Array.from({ length: 144 }, (_, i) => [i % 12, Math.floor(i / 12), z, 0, 0, nz]);
  const top = sheet(0, 1), bottom = sheet(-1.5, -1), points = Float32Array.from([...top, ...bottom].flat());
  const clear = new Uint8Array(288).fill(STATE.clear), marks = grid => grid.grid.reduce((n, label) => n + (label !== 255 && label >= BORDER ? 1 : 0), 0);
  // The top one piece and the bottom another: their labels touch inside the wall, and no seam runs there.
  const wall = labelGrid(points, Uint8Array.from({ length: 288 }, (_, i) => i < 144 ? 0 : 1), clear, 1, [0, 0, -1.5], [11, 11, 0]);
  assert.equal(marks(wall), 0);
  // Each sheet in two pieces, left and right: marked along the line between them, on both sheets.
  const split = labelGrid(points, Uint8Array.from({ length: 288 }, (_, i) => i % 12 < 6 ? 0 : 1), clear, 1, [0, 0, -1.5], [11, 11, 0]);
  assert(marks(split) > 40, `${marks(split)} cells marked`);
  const [w] = split.dims;
  // (The mark is on the cells the border is worked out in: those within about two cells of it.)
  split.grid.forEach((label, at) => { if (label !== 255 && label >= BORDER) { const x = split.origin[0] + (at % w + .5) * split.cell; assert(x > 2.5 && x < 8.5, `a mark at x ${x}`); } });
});

test('painted strokes claim the surface within their radius, the later stroke where two overlap; rubbing out gives it back', () => {
  // Twenty points along x, one apart.
  const points = Float32Array.from(Array.from({ length: 20 }, (_, i) => [i, 0, 0, 0, 0, 1]).flat());
  const pullOf = role => [7, 8, 9][role] ?? -1;
  assert.equal(paintedPulls(undefined, points, 1, pullOf), null);
  assert.equal(paintedPulls([], points, 1, pullOf), null);
  const strokes = [
    { role: 0, radius: 2.5, points: [5, 0, 0, 8, 0, 0] },      // 3 to 10
    { role: 2, radius: 1.5, points: [9, 0, 0] },                // 8 to 10, over the first
    { role: -1, radius: .5, points: [4, 0, 0] },                // 4 rubbed out
    { role: 5, radius: 3, points: [15, 0, 0] },                 // a piece the pins do not have: nothing
  ];
  assert.deepEqual([...paintedPulls(strokes, points, 1, pullOf)], [-1, -1, -1, 7, -1, 7, 7, 7, 9, 9, 9, -1, -1, -1, -1, -1, -1, -1, -1, -1]);
});

test('painted strokes of every size, laid over one another, give what working through them one by one gives', () => {
  // A cloud of points, and strokes from a tenth of the spacing to far larger than the cloud.
  let seed = 7;
  const random = () => { seed = (Math.imul(seed, 1103515245) + 12345) | 0; return ((seed >>> 8) & 0xffff) / 0x10000; };
  const count = 3000, points = new Float32Array(count * 6);
  for (let i = 0; i < count; i++) { points[i * 6] = random() * 40 - 20; points[i * 6 + 1] = random() * 40 - 20; points[i * 6 + 2] = random() * 6; points[i * 6 + 5] = 1; }
  const radii = [.1, .7, 1, 2, 3.3, 6, 11, 500];
  const strokes = Array.from({ length: 60 }, (_, n) => ({ role: n % 9 === 4 ? -1 : n % 5, radius: radii[n % radii.length],
    points: Array.from({ length: 1 + n % 7 }, () => [random() * 44 - 22, random() * 44 - 22, random() * 8 - 1]).flat() }));
  // (Role 4 has no pull: its strokes say nothing.)
  const pullOf = role => role === 4 ? -1 : 10 + role;
  const slow = (list) => {
    const forced = new Int32Array(count).fill(-1);
    for (const stroke of list) {
      const pull = stroke.role < 0 ? -1 : pullOf(stroke.role);
      if (stroke.role >= 0 && pull < 0) continue;
      for (let n = 0; n < stroke.points.length; n += 3) for (let i = 0; i < count; i++) {
        if (Math.hypot(points[i * 6] - stroke.points[n], points[i * 6 + 1] - stroke.points[n + 1], points[i * 6 + 2] - stroke.points[n + 2]) <= stroke.radius) forced[i] = pull;
      }
    }
    return forced;
  };
  // (Without the brush larger than everything, and with it in the middle of the others.)
  for (const list of [strokes.filter(stroke => stroke.radius < 100), strokes]) {
    const fast = paintedPulls(list, points, 1, pullOf), reference = slow(list);
    assert.deepEqual([...fast], [...reference]);
    assert(reference.some(v => v >= 0) && reference.some(v => v < 0));
  }
});

test('paint on a ball moves surface from one block to the other, and what the new block cannot release is trapped', async () => {
  const run = pins => executeMatrixJob(wasmPaint, undefined, { ...job([ball()], 'rough'), matrix: { pass: 'rough', millimetre: 1, pins } });
  const wasmPaint = await wasm();
  const run2 = pins => executeMatrixJob(wasmPaint, undefined, { ...job([ball(), holeX()], 'rough'), matrix: { pass: 'rough', millimetre: 1, pins } });
  const parting = [0, 0, 1];
  const plain = await run({ parting, pieces: [] }), painted = await run({ parting, pieces: [], paint: [{ role: 0, radius: 8, points: [0, 0, -20] }] });
  const at = (r, p) => r.arrangements[0].grid[[0, 1, 2].map(k => Math.floor((p[k] - r.origin[k]) / r.cell)).reduce((s, c, k) => k === 0 ? c : k === 1 ? s + r.dims[0] * c : s + r.dims[0] * r.dims[1] * c, 0)];
  // The south pole: the lower block's, released; painted onto the upper block, it is that block's and trapped.
  assert.equal(at(plain, [0, 0, -20]) & 15, 1);
  assert.equal((at(plain, [0, 0, -20]) >> 4) & 7, STATE.clear);
  assert.equal(at(painted, [0, 0, -20]) & 15, 0);
  assert.notEqual((at(painted, [0, 0, -20]) >> 4) & 7, STATE.clear);
  assert.equal(plain.arrangements[0].counts.trapped, 0);
  assert(painted.arrangements[0].counts.trapped + painted.arrangements[0].counts.unresolved > 0, JSON.stringify(painted.arrangements[0].counts));
  // Away from the brush nothing changed: the north pole and the equator's far side.
  assert.equal(at(painted, [0, 0, 20]), at(plain, [0, 0, 20]));
  // Paint the block cannot release is drawn in a state of its own (a harsh red), wherever it is trapped beyond
  // doubt; the count still says trapped. Without paint, nothing is drawn so.
  const harsh = r => r.arrangements[0].grid.reduce((n, label) => n + (label !== 255 && ((label >> 4) & 7) === OVERPAINTED ? 1 : 0), 0);
  assert.equal(harsh(plain), 0);
  assert(painted.arrangements[0].counts.trapped > 0, JSON.stringify(painted.arrangements[0].counts));
  assert(harsh(painted) > 0);
  assert.equal((at(painted, [0, 0, -20]) >> 4) & 7, OVERPAINTED);
  // Trapped surface nobody painted keeps the ordinary state: a hole neither block draws, with paint elsewhere.
  const hole = await run2({ parting, pieces: [], paint: [{ role: 0, radius: 3, points: [0, 0, 20] }] });
  assert(hole.arrangements[0].counts.trapped > 0);
  assert.equal(harsh(hole), 0);
});

test('the border between pieces is given to the display as a smooth line through the steps of the cells; the labels are not changed', () => {
  // A sheet of points facing up. (A quarter off the cells' own lines, so that no cell lies exactly between two.)
  const points = Float32Array.from(Array.from({ length: 24 * 24 }, (_, i) => [i % 24 + .25, Math.floor(i / 24) + .25, 0, 0, 0, 1]).flat());
  const clear = new Uint8Array(24 * 24).fill(STATE.clear);
  const grids = piece => [labelGrid(points, piece, clear, 1, [0, 0, 0], [23, 23, 0]), labelGrid(points, piece, clear, 1, [0, 0, 0], [23, 23, 0], true)];
  // Which side of the smooth border a cell's centre is on, and how far (+ in the lower-numbered piece).
  const side = byte => ((byte >> 2) - 32) / 31;
  // Along each row of cells through the sheet (away from its ends): where the labels change, and where the smooth
  // border crosses (between the two cells whose sides differ in sign, in proportion).
  const crossings = grid => {
    const [w, h] = grid.dims, z = Math.floor(-grid.origin[2] / grid.cell), labels = [], smooth = [];
    for (let y = 0; y < h; y++) {
      const cy = grid.origin[1] + (y + .5) * grid.cell;
      if (cy < 5 || cy > 18) continue;
      for (let x = 0; x + 1 < w; x++) {
        const at = x + w * (y + h * z), a = grid.grid[at], b = grid.grid[at + 1];
        if (a === 255 || b === 255) continue;
        if ((a ^ b) & 15) labels.push([cy, x + 1]);
        const s = side(grid.edge[at]), t = side(grid.edge[at + 1]);
        if (grid.edge[at] > 3 && grid.edge[at + 1] > 3 && (s > 0) !== (t > 0)) smooth.push([cy, x + .5 + s / (s - t)]);
      }
    }
    return { labels, smooth };
  };
  const spread = values => Math.max(...values) - Math.min(...values);

  // Two pieces whose border steps in and out by one point from row to row.
  const stepping = Uint8Array.from({ length: 24 * 24 }, (_, i) => (i % 24 < 12 + (Math.floor(i / 24) % 2) ? 0 : 1));
  const [drawn, plain] = grids(stepping);
  // The labels are the pieces as they are, to the cell: only the mark of where the border is worked out differs.
  drawn.grid.forEach((label, at) => assert.equal(label & ~BORDER, plain.grid[at] & ~BORDER));
  const found = crossings(drawn);
  assert.equal(spread(found.labels.map(c => c[1])), 1, 'the labels step by a cell');
  assert.equal(found.smooth.length, found.labels.length, 'one crossing a row');
  assert(spread(found.smooth.map(c => c[1])) < .2, `the smooth border wanders by ${spread(found.smooth.map(c => c[1]))} of a cell`);
  // Every marked cell the sheet passes through (the two layers of cells it lies between, within its ends) is drawn
  // the smooth way, and knows whether its piece is the lower-numbered. (Cells further off are never drawn: they stay plain.)
  let smoothCells = 0;
  drawn.grid.forEach((label, at) => {
    const [gw, gh] = drawn.dims, centre = drawn.origin[2] + (Math.floor(at / (gw * gh)) + .5) * drawn.cell;
    const cy = drawn.origin[1] + (Math.floor(at / gw) % gh + .5) * drawn.cell;
    if (label === 255 || label < BORDER || Math.abs(centre) > .6 || cy < 1 || cy > 22) return;
    assert.equal(drawn.edge[at] & EDGE_PLAIN, 0);
    assert.equal(!!(drawn.edge[at] & EDGE_LOW), (label & 15) === 0);
    // And, after the border's bytes, the piece across the border: the other of the two.
    assert.equal(drawn.edge.length, 2 * drawn.grid.length);
    assert.equal(drawn.edge[drawn.grid.length + at], 1 - (label & 15));
    smoothCells++;
  });
  assert(smoothCells > 100, `${smoothCells} cells`);
  // The plain way: only the cells with another piece beside them are marked, and say so.
  plain.grid.forEach((label, at) => assert.equal(plain.edge[at], label !== 255 && label >= BORDER ? EDGE_PLAIN : 0));

  // A border running at a slant: a staircase in the labels, a straight line to the display.
  const slant = Uint8Array.from({ length: 24 * 24 }, (_, i) => (i % 24 + Math.floor(i / 24) / 2 < 17 ? 0 : 1));
  const sloped = crossings(grids(slant)[0]);
  // (How far each crossing lies from the straight line through them all: x = c - y / 2.)
  const off = list => { const c = list.reduce((sum, [y, x]) => sum + x + y / 2, 0) / list.length; return Math.max(...list.map(([y, x]) => Math.abs(x + y / 2 - c))); };
  assert(off(sloped.labels) > .2, `the labels: ${off(sloped.labels)}`);
  assert(off(sloped.smooth) < .12, `the smooth border: ${off(sloped.smooth)} of a cell off the line`);

  // Where three pieces meet, the border is worked out the plain way; along each border away from there, the smooth way.
  const three = Uint8Array.from({ length: 24 * 24 }, (_, i) => (i % 24 < 12 ? 0 : Math.floor(i / 24) < 12 ? 1 : 2));
  const [meeting] = grids(three), [w, h] = meeting.dims, layer = Math.floor(-meeting.origin[2] / meeting.cell);
  const cellAt = (x, y) => Math.floor(x - meeting.origin[0]) + w * (Math.floor(y - meeting.origin[1]) + h * layer);
  assert.equal(meeting.edge[cellAt(12, 12)] & EDGE_PLAIN, EDGE_PLAIN);
  for (const [x, y] of [[12, 4], [12, 20], [19, 12]]) { assert(meeting.grid[cellAt(x, y)] >= BORDER, `${x}, ${y}`); assert.equal(meeting.edge[cellAt(x, y)] & EDGE_PLAIN, 0, `${x}, ${y}`); }

  // A piece one point wide between two parts of another would be smoothed away: it is drawn as it is, the plain
  // way, in the same cells.
  const strip = Uint8Array.from({ length: 24 * 24 }, (_, i) => (i % 24 === 12 ? 1 : 0));
  const [thin, thinPlain] = grids(strip);
  thin.grid.forEach((label, at) => assert.equal(label & ~BORDER, thinPlain.grid[at] & ~BORDER));
  assert(thin.grid.some(label => label !== 255 && label >= BORDER));
  thin.grid.forEach((label, at) => { if (label !== 255 && label >= BORDER) assert.equal(thin.edge[at] & EDGE_PLAIN, EDGE_PLAIN); });
});

test('paint for a further piece is held whatever it costs: a wide dab its pull cannot release is part of its piece and says so; a small dab apart from the piece the same', async () => {
  const module = await wasm(), pieces = [{ direction: [1, 0, 0], anchor: [13, -1, 0] }];
  const run = paint => executeMatrixJob(module, undefined, { ...job([ball(), holeX(), holeZ()]), matrix: { pass: 'rough', millimetre: 1, pins: { pieces, ...(paint ? { paint } : {}) } } });
  // (A place on the far side from the hole, well inside one block.)
  const FAR = [-14.14, 0, -14.14];
  const plain = await run(), shown = r => r.arrangements[r.byBudget[12]];
  const at = (r, p) => shown(r).grid[[0, 1, 2].map(k => Math.floor((p[k] - r.origin[k]) / r.cell)).reduce((s, c, k) => k === 0 ? c : k === 1 ? s + r.dims[0] * c : s + r.dims[0] * r.dims[1] * c, 0)];
  const role = (r, p) => shown(r).roles[at(r, p) & 15], state = (r, p) => (at(r, p) >> 4) & 7;
  // The user's pull along the hole is the third piece; the far side of the ball is a block's, released.
  assert.deepEqual(shown(plain).roles, [0, 1, 2]);
  assert(role(plain, FAR) < 2);
  assert.equal(state(plain, FAR), STATE.clear);
  // A wide dab on the far side, which that pull cannot release: the user's piece all the same, and it says so.
  const wide = await run([{ role: 2, radius: 14, points: FAR }]);
  assert(wide.byBudget.slice(3).every(n => n > 0), `the paint is not given up for two blocks: ${wide.byBudget}`);
  assert.equal(role(wide, FAR), 2);
  assert(state(wide, FAR) >= STATE.tolerated);
  assert(shown(wide).counts.trapped > shown(plain).counts.trapped);
  // The hole is still the user's piece, released.
  assert.equal(role(wide, [13, -1, 0]) , 2);
  // The dab and the hole are one piece, in two parts: one number, one part to play.
  assert.deepEqual(shown(wide).roles, [0, 1, 2]);
  assert.equal(at(wide, FAR) & 15, at(wide, [13, -1, 0]) & 15);
  // And it is what is shown first: the paint is not given up to be free of traps.
  assert(wide.fewest !== null && wide.arrangements[wide.byBudget[wide.fewest]].roles.includes(2) && wide.arrangements[wide.byBudget[wide.fewest]].counts.trapped > 0, `fewest ${wide.fewest}`);
  // A dab too small to make a piece on its own (under 15 mm square) is the pull's all the same: held, in the same
  // piece, and drawn as paint that asks too much where the pull cannot release it.
  const small = await run([{ role: 2, radius: 4, points: FAR }]);
  assert.deepEqual(shown(small).roles, [0, 1, 2]);
  assert.equal(role(small, FAR), 2);
  assert.equal(state(small, FAR), OVERPAINTED);
  assert(shown(small).counts.trapped > shown(plain).counts.trapped);
  // A pull that follows its paint keeps the piece it was set on all the same: paint apart from the piece that it
  // cannot release does not make it leave the hole to chase the paint, at a quick check or a fine one.
  // (The parting set, so that both checks part the ball the same way.)
  for (const pass of ['rough', 'fine']) {
    const following = await executeMatrixJob(module, undefined, { ...job([ball(), holeX(), holeZ()], pass), matrix: { pass, millimetre: 1,
      pins: { parting: [0, 0, 1], pieces: [{ ...pieces[0], follows: true }], paint: [{ role: 2, radius: 4, points: FAR }] } } });
    assert.deepEqual(following.pulled, [], pass);
    assert.deepEqual(shown(following).roles, [0, 1, 2], pass);
    assert(shown(following).pulls[6] > .99, `${pass}: ${shown(following).pulls.slice(6)}`);
  }
  // The brush is sized by the form's longest side, the same whichever pass answers.
  assert(Math.abs(plain.extent - 40) < 1, String(plain.extent));
});

test('many dabs painted for one of the two blocks are parts of that block: one piece, never more pieces than there are numbers for', async () => {
  const module = await wasm();
  // Eighteen small dabs for the upper block, scattered over the lower one; and a pull of the user's along the hole.
  const dabs = Array.from({ length: 18 }, (_, n) => { const t = n * 2.4, lat = -.35 - .05 * (n % 5); return { role: 0, radius: 2, points: [20 * Math.cos(lat) * Math.cos(t), 20 * Math.cos(lat) * Math.sin(t), 20 * Math.sin(lat)] }; });
  const r = await executeMatrixJob(module, undefined, { ...job([ball(), holeX(), holeZ()]), matrix: { pass: 'rough', millimetre: 1,
    pins: { parting: [0, 0, 1], pieces: [{ direction: [1, 0, 0], anchor: [13, -1, 0] }], paint: dabs } } });
  for (let budget = 2; budget <= 12; budget++) {
    const a = r.arrangements[r.byBudget[budget]];
    assert(a.pieces <= 12, `budget ${budget}: ${a.pieces} pieces`);
    assert.equal(a.roles.filter(role => role === 0).length, 1, `budget ${budget}: ${a.roles}`);
    a.grid.forEach(label => { if (label !== 255) assert((label & 15) < a.pieces && ((label >> 4) & 7) <= OVERPAINTED); });
  }
  // The dabs are drawn as the upper block's, and as paint that asks too much of it.
  const shown = r.arrangements[r.byBudget[r.fewest ?? 12]];
  assert(shown.grid.some(label => label !== 255 && (label & 15) === shown.roles.indexOf(0) && ((label >> 4) & 7) === OVERPAINTED));
});

test('a seam drawn round a ball\'s top makes the cap a piece of its own, quickly drawn or not; a cap too small, or a seam that does not close, divides nothing', async () => {
  const module = await wasm(), parting = [0, 0, 1];
  const run = seams => executeMatrixJob(module, undefined, { ...job([ball()]), matrix: { pass: 'rough', millimetre: 1, pins: { parting, pieces: [], ...(seams ? { seams } : {}) } } });
  const ring = (degrees, step) => { const points = [], lat = degrees * Math.PI / 180; for (let d = 0; d <= 360; d += step) points.push(20 * Math.cos(lat) * Math.cos(d * Math.PI / 180), 20 * Math.cos(lat) * Math.sin(d * Math.PI / 180), 20 * Math.sin(lat)); return points; };
  const plain = await run();
  assert.deepEqual([plain.fewest, plain.arrangements.length, plain.seams.length], [2, 1, 0]);
  for (const step of [10, 45]) {
    // (At 45 degrees a step, the line as drawn cuts straight through the ball between its points: it is set on the surface.)
    const r = await run([{ points: ring(45, step) }]), shown = r.arrangements[r.byBudget[r.fewest]];
    assert.equal(r.fewest, 3, `step ${step}`);
    assert.deepEqual(shown.roles, [0, 1, 0]);
    assert.equal(shown.counts.trapped + shown.counts.unresolved + shown.counts.tolerated, 0);
    // The cap: about 28 mm across (the ring's width), seen along its pull.
    assert(Math.abs(shown.shapes[2].across[0] - 28.3) < 3 && Math.abs(shown.shapes[2].across[1] - 28.3) < 3, String(shown.shapes[2].across));
    // The seam as taken: one line on the surface (lifted a little off it), all the way round.
    assert.equal(r.seams.length, 1);
    const line = r.seams[0], radii = Array.from({ length: line.length / 3 }, (_, n) => Math.hypot(line[n * 3], line[n * 3 + 1], line[n * 3 + 2]));
    assert(radii.every(v => v > 19.5 && v < 21.5), `${Math.min(...radii)} to ${Math.max(...radii)}`);
    assert(Math.hypot(line[0] - line.at(-3), line[1] - line.at(-2), line[2] - line.at(-1)) < 3);
    // The labels: the pole is the cap's, and the border runs where the seam is.
    const at = p => shown.grid[[0, 1, 2].map(k => Math.floor((p[k] - r.origin[k]) / r.cell)).reduce((s, c, k) => k === 0 ? c : k === 1 ? s + r.dims[0] * c : s + r.dims[0] * r.dims[1] * c, 0)];
    assert.equal(at([0, 0, 20]) & 15, 2);
    assert.equal(at([20 * Math.cos(.3), 0, 20 * Math.sin(.3)]) & 15, 0);
    assert.equal(at([0, 0, -20]) & 15, 1);
  }
  // A cap under the smallest workable piece is not one; a seam that stops half way round divides nothing. Both are still shown as drawn.
  for (const seam of [ring(80, 10), ring(45, 10).slice(0, 57)]) {
    const r = await run([{ points: seam }]);
    assert.deepEqual([r.fewest, r.arrangements[r.byBudget[12]].pieces, r.seams.length], [2, 2, 1]);
  }
});

/** Whether two points are joined by neighbours, given the pairs a seam parts. */
function joined(points, reach, cut, from, to) {
  const graph = neighbours(points, reach, cut), seen = new Uint8Array(points.length / 6), stack = [from];
  seen[from] = 1;
  while (stack.length) { const i = stack.pop(); for (let e = graph.start[i]; e < graph.start[i + 1]; e++) { const j = graph.list[e]; if (!seen[j]) { seen[j] = 1; stack.push(j); } } }
  return seen[to] === 1;
}

test('a seam holds round sharp edges and at its own corners: a belt round a cube, and a three-cornered line on a ball, part the surface in two', () => {
  // A cube 40 across, points 1 apart on each face (half a step in from the edges), with the faces' normals.
  const cube = [];
  for (const axis of [0, 1, 2]) for (const side of [-1, 1]) for (let u = -19.5; u < 20; u++) for (let v = -19.5; v < 20; v++) {
    const p = [0, 0, 0], n = [0, 0, 0];
    p[axis] = side * 20; p[(axis + 1) % 3] = u; p[(axis + 2) % 3] = v; n[axis] = side;
    cube.push(...p, ...n);
  }
  const points = Float32Array.from(cube), nearest = target => { let best = 0, least = Infinity; for (let i = 0; i < points.length / 6; i++) { const d = Math.hypot(points[i * 6] - target[0], points[i * 6 + 1] - target[1], points[i * 6 + 2] - target[2]); if (d < least) { least = d; best = i; } } return best; };
  const top = nearest([0, 0, 20]), bottom = nearest([0, 0, -20]), reach = 2;
  assert.equal(joined(points, reach, undefined, top, bottom), true);
  // A belt at z = 5.2, drawn corner to corner (each stretch along a face, the corners on the cube's upright edges).
  const belt = { points: [[20, -20], [20, 20], [-20, 20], [-20, -20], [20, -20]].flatMap(([x, y]) => [x, y, 5.2]) };
  const taken = seamCuts([belt], points, reach);
  assert(taken.cut.length > 0 && taken.lines.length >= 1);
  assert.equal(joined(points, reach, taken.cut, top, bottom), false);
  // Every pair parted lies by the belt: nothing far from it is cut.
  for (const i of taken.cut) assert(Math.abs(points[i * 6 + 2] - 5.2) <= reach * 1.3 || Math.abs(points[i * 6 + 2]) === 20, String(points[i * 6 + 2]));
  // Short of closing by one face: the surface is still one.
  const open = seamCuts([{ points: belt.points.slice(0, 12) }], points, reach);
  assert.equal(joined(points, reach, open.cut, top, bottom), true);
  // A ball, evenly sampled; a line of three corners round its top, drawn with long straight stretches.
  const count = 6000, ball = new Float32Array(count * 6), golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i++) { const z = 1 - 2 * (i + .5) / count, r = Math.sqrt(1 - z * z), t = golden * i; ball.set([20 * r * Math.cos(t), 20 * r * Math.sin(t), 20 * z, r * Math.cos(t), r * Math.sin(t), z], i * 6); }
  const spacing = Math.sqrt(4 * Math.PI * 400 / count), corner = d => [14 * Math.cos(d * Math.PI / 180), 14 * Math.sin(d * Math.PI / 180), Math.sqrt(400 - 196)];
  const three = seamCuts([{ points: [0, 120, 240, 0].flatMap(corner) }], ball, spacing * 2);
  assert.equal(joined(ball, spacing * 2, three.cut, 0, count - 1), false);
  assert.equal(joined(ball, spacing * 2, undefined, 0, count - 1), true);
  // Nothing near the line, or a line of one place: no seam, and nothing parted.
  assert.deepEqual([...seamCuts([{ points: [0, 0, 0, 0, 0, 0] }, { points: [0, 0, 20, 0, 0, 20] }], ball, spacing * 2).cut], []);
});

test('a seam ring that the two blocks\' own border crosses still leaves nothing trapped; closed-off areas never cost the two blocks their own pieces', async () => {
  const module = await wasm();
  const ring = (axis, degrees) => { const points = [], lat = degrees * Math.PI / 180; for (let d = 0; d <= 360; d += 10) { const p = [20 * Math.cos(lat) * Math.cos(d * Math.PI / 180), 20 * Math.cos(lat) * Math.sin(d * Math.PI / 180), 20 * Math.sin(lat)]; points.push(...(axis === 2 ? p : axis === 0 ? [p[2], p[0], p[1]] : [p[1], p[2], p[0]])); } return points; };
  // A plain ball with no parting set: whichever way Matrix parts it, rings about all three axes cannot all sit clear of the border.
  for (const axis of [0, 1, 2]) {
    const r = await executeMatrixJob(module, undefined, { ...job([ball()]), matrix: { pass: 'rough', millimetre: 1, pins: { pieces: [], seams: [{ points: ring(axis, 45) }] } } });
    assert(r.fewest !== null && r.fewest >= 3, `axis ${axis}: fewest ${r.fewest}`);
    const shown = r.arrangements[r.byBudget[r.fewest]];
    assert.equal(shown.counts.trapped + shown.counts.tolerated, 0, `axis ${axis}: ${JSON.stringify(shown.counts)}`);
  }
  // Two holes, a parting set, and two rings on the lower block: at every budget both blocks are still there, and
  // no budget shows more trapped than the two blocks leave.
  const r = await executeMatrixJob(module, undefined, { ...job([ball(), holeX(), holeZ()]), matrix: { pass: 'rough', millimetre: 1, pins: { parting: [0, 0, 1], pieces: [],
    seams: [{ points: ring(2, -50) }, { points: ring(1, 60) }] } } });
  const two = r.arrangements[0].counts.trapped;
  for (let budget = 2; budget <= 12; budget++) {
    const a = r.arrangements[r.byBudget[budget]];
    assert(a.roles.includes(0) && a.roles.includes(1), `budget ${budget}: ${a.roles}`);
    assert(a.counts.trapped <= two, `budget ${budget}: ${a.counts.trapped} trapped against ${two}`);
  }
});

test('paint and seams the form has moved from under are reported adrift; those still on it, or half on it, are not', async () => {
  const module = await wasm();
  const ring = Array.from({ length: 37 }, (_, n) => [14.14 * Math.cos(n * Math.PI / 18), 14.14 * Math.sin(n * Math.PI / 18), 14.14]).flat();
  const pins = { parting: [0, 0, 1], pieces: [], paint: [{ role: 0, radius: 3, points: [0, 0, 20, 2, 0, 19.9] }, { role: 1, radius: 3, points: [0, 0, -20] }], seams: [{ points: ring }] };
  const run = (objects, with_ = pins) => executeMatrixJob(module, undefined, { ...job(objects), matrix: { pass: 'rough', millimetre: 1, pins: with_ } });
  // On the ball they were made on: nothing adrift.
  const on = await run([ball()]);
  assert.deepEqual(on.adrift, { paint: [], seams: [], of: [2, 1] });
  // The ball moved well away: every stroke and the seam are adrift, and the seam is not drawn.
  const moved = () => shape('a-ball', 'sdf-sphere', new THREE.Matrix4().makeScale(20, 20, 20).setPosition(100, 0, 0));
  const off = await run([moved()]);
  assert.deepEqual(off.adrift, { paint: [0, 1], seams: [0], of: [2, 1] });
  assert.equal(off.seams.length, 0);
  // The ball made smaller, its top lowered to z = 12: the strokes at the old poles are adrift; a stroke with half its points on the new top is not.
  const small = () => shape('a-ball', 'sdf-sphere', new THREE.Matrix4().makeScale(12, 12, 12));
  const half = { ...pins, paint: [...pins.paint, { role: 0, radius: 3, points: [0, 0, 12, 1, 0, 12, 0, 0, 20, 1, 0, 20] }] };
  const shrunk = await run([small()], half);
  assert.deepEqual(shrunk.adrift.paint, [0, 1]);
  assert.deepEqual(shrunk.adrift.of, [3, 1]);
  // No paint and no seams: nothing to report.
  assert.deepEqual((await run([ball()], { parting: [0, 0, 1], pieces: [] })).adrift, { paint: [], seams: [], of: [0, 0] });
});

test('small dabs lying on the form are not taken for strays, on a rough check or a fine one', async () => {
  const module = await wasm();
  // Sixty dabs with a brush of one hundredth of the ball's width, set exactly on its surface, all over it.
  const golden = Math.PI * (3 - Math.sqrt(5));
  const paint = Array.from({ length: 60 }, (_, n) => { const z = 1 - 2 * (n + .5) / 60, r = Math.sqrt(1 - z * z); return { role: z >= 0 ? 0 : 1, radius: .4, points: [20 * r * Math.cos(golden * n), 20 * r * Math.sin(golden * n), 20 * z] }; });
  for (const pass of ['rough', 'fine']) {
    const r = await executeMatrixJob(module, undefined, { ...job([ball()], pass), matrix: { pass, millimetre: 1, pins: { parting: [0, 0, 1], pieces: [], paint } } });
    assert.deepEqual(r.adrift, { paint: [], seams: [], of: [60, 0] }, pass);
  }
  // The same dabs a little way off the surface (more than a spacing and the brush): all strays.
  const off = paint.map(stroke => ({ ...stroke, points: stroke.points.map(v => v * 1.3) }));
  const r = await executeMatrixJob(module, undefined, { ...job([ball()]), matrix: { pass: 'rough', millimetre: 1, pins: { parting: [0, 0, 1], pieces: [], paint: off } } });
  assert.equal(r.adrift.paint.length, 60);
});

test('a pull of the user\'s belongs to one piece: two pieces Matrix gave one direction stay two, each taken up on its own', async () => {
  const module = await wasm();
  // Two blind holes well apart, both along x, in a ball 60 across parted along z: one direction releases both, as two pieces.
  const hole = (id, y) => shape(id, 'sdf-cylinder', new THREE.Matrix4().makeRotationZ(Math.PI / 2).multiply(new THREE.Matrix4().makeScale(4, 20, 4)).setPosition(30, y, 0), 'subtract');
  const form = () => [shape('a-ball', 'sdf-sphere', new THREE.Matrix4().makeScale(30, 30, 30)), hole('b-hole-1', 14), hole('c-hole-2', -14)];
  const run = pins => executeMatrixJob(module, undefined, { ...job(form()), matrix: { pass: 'rough', millimetre: 1, pins } });
  const shown = r => r.arrangements[r.byBudget[12]], parting = [0, 0, 1];
  const plain = shown(await run({ parting, pieces: [] }));
  assert.deepEqual(plain.roles, [0, 1, -1, -1]);
  const pullOf = (a, q) => a.pulls.slice(q * 3, q * 3 + 3), centreOf = (a, q) => a.centres.slice(q * 3, q * 3 + 3);
  assert.deepEqual(pullOf(plain, 2), pullOf(plain, 3));
  // One taken up (its pull as it was, its arrow where its piece stood): it alone is the user's; the other is still Matrix's own.
  const upper = [2, 3].find(q => centreOf(plain, q)[1] > 0), lower = 5 - upper;
  const first = { direction: pullOf(plain, upper), anchor: centreOf(plain, upper) };
  const one = shown(await run({ parting, pieces: [first] }));
  assert.deepEqual([...one.roles].sort(), [-1, 0, 1, 2]);
  assert(centreOf(one, one.roles.indexOf(2))[1] > 0 && centreOf(one, one.roles.indexOf(-1))[1] < 0);
  // The other taken up too: two pulls of the user's with one direction, a piece each.
  const second = { direction: pullOf(plain, lower), anchor: centreOf(plain, lower) };
  const two = shown(await run({ parting, pieces: [first, second] }));
  assert.deepEqual([...two.roles].sort(), [0, 1, 2, 3]);
  assert(centreOf(two, two.roles.indexOf(2))[1] > 0 && centreOf(two, two.roles.indexOf(3))[1] < 0);
  // Paint for the second on its own piece is the second's; the first's piece is not touched by it.
  const painted = shown(await run({ parting, pieces: [first, second], paint: [{ role: 3, radius: 4, points: [26.5, -14, 0] }] }));
  assert.deepEqual([...painted.roles].sort(), [0, 1, 2, 3]);
  assert(centreOf(painted, painted.roles.indexOf(3))[1] < 0 && centreOf(painted, painted.roles.indexOf(2))[1] > 0);
  // The second turned a little: it turns alone, and the first keeps its direction.
  const turned = shown(await run({ parting, pieces: [first, { ...second, direction: [Math.cos(.03), 0, Math.sin(.03)] }] }));
  assert.deepEqual([...turned.roles].sort(), [0, 1, 2, 3], String(turned.roles));
  assert.deepEqual(pullOf(turned, turned.roles.indexOf(2)), pullOf(plain, upper));
  assert(Math.abs(pullOf(turned, turned.roles.indexOf(3))[2] - Math.sin(.03)) < 1e-6);
  assert(centreOf(turned, turned.roles.indexOf(3))[1] < 0 && centreOf(turned, turned.roles.indexOf(2))[1] > 0);
});

test('a pull that follows its paint is chosen again for what its piece holds; one set by hand stays', async () => {
  const module = await wasm();
  const run = pins => executeMatrixJob(module, undefined, { ...job([ball(), holeX()]), matrix: { pass: 'rough', millimetre: 1, pins } });
  const shown = r => r.arrangements[r.byBudget[12]], parting = [0, 0, 1];
  // A pull set a good way off the hole's line (40 degrees): it still takes the hole's mouth, but cannot draw the hole.
  const off = [Math.cos(.7), Math.sin(.7), 0], anchor = [14, 0, 0], paint = [{ role: 2, radius: 5, points: [16, 0, 0, 12, 0, 0, 8, 0, 0] }];
  const fixed = shown(await run({ parting, pieces: [{ direction: off, anchor }], paint }));
  const mine = a => a.roles.indexOf(2), pullOf = (a, q) => a.pulls.slice(q * 3, q * 3 + 3);
  assert(mine(fixed) >= 0);
  assert(Math.abs(pullOf(fixed, mine(fixed))[1] - Math.sin(.7)) < 1e-6);
  assert(fixed.shapes[mine(fixed)].held > .2, String(fixed.shapes[mine(fixed)].held));
  // Following its paint: the pull that releases the painted hole is chosen, along x, and the piece releases.
  const following = shown(await run({ parting, pieces: [{ direction: off, anchor, follows: true }], paint }));
  assert(mine(following) >= 0);
  assert(pullOf(following, mine(following))[0] > .97, String(pullOf(following, mine(following))));
  assert(following.shapes[mine(following)].held < fixed.shapes[mine(fixed)].held / 2, `${following.shapes[mine(following)].held} against ${fixed.shapes[mine(fixed)].held}`);
  // With no paint for it, a following pull is chosen for all its piece holds (what the Best pull button asks for,
  // the owner's decision of 2026-11-20): never a worse pull than the one it was set with.
  const set = shown(await run({ parting, pieces: [{ direction: off, anchor }] }));
  const bare = shown(await run({ parting, pieces: [{ direction: off, anchor, follows: true }] }));
  if (mine(bare) >= 0 && mine(set) >= 0) assert(bare.shapes[mine(bare)].held <= set.shapes[mine(set)].held + 1e-9, `${bare.shapes[mine(bare)].held} against ${set.shapes[mine(set)].held}`);
});

test('a pull turned a long way keeps its part wherever its piece now is; the other piece of its old direction does not turn with it', async () => {
  const module = await wasm();
  // Holes along x and z in a ball parted along y: a piece each.
  const form = () => [ball(), holeX(), holeZ()], parting = [0, 1, 0];
  const run = (pins, pass = 'rough') => executeMatrixJob(module, undefined, { ...job(form(), pass), matrix: { pass, millimetre: 1, pins } });
  const plain = await run({ parting, pieces: [] }), top = plain.arrangements[plain.byBudget[12]];
  const pullOf = (a, q) => a.pulls.slice(q * 3, q * 3 + 3), centreOf = (a, q) => a.centres.slice(q * 3, q * 3 + 3);
  const xPiece = [2, 3].find(q => Math.abs(pullOf(top, q)[0]) > .9);
  assert(xPiece !== undefined, String(top.pulls));
  // The x hole's pull taken up, then turned all the way to z: it holds the z hole's piece now, far from where it was set.
  for (const pass of ['rough', 'fine']) {
    const r = await run({ parting, pieces: [{ direction: [0, 0, 1], anchor: centreOf(top, xPiece) }] }, pass);
    for (let budget = 3; budget <= 12; budget++) {
      const a = r.arrangements[r.byBudget[budget]], mine = a.roles.indexOf(2);
      assert(mine >= 0, `${pass}, budget ${budget}: ${a.roles}`);
      assert(pullOf(a, mine)[2] > .99 && centreOf(a, mine)[2] > 5, `${pass}, budget ${budget}: ${pullOf(a, mine)} at ${centreOf(a, mine)}`);
    }
  }
  // Two holes of one direction (in a larger ball), one taken up and its arrow turned a few degrees: the other
  // piece is Matrix's own and keeps a pull of Matrix's own, straight along x, not the user's turned one.
  const hole = (id, y) => shape(id, 'sdf-cylinder', new THREE.Matrix4().makeRotationZ(Math.PI / 2).multiply(new THREE.Matrix4().makeScale(4, 20, 4)).setPosition(30, y, 0), 'subtract');
  const pair = pins => executeMatrixJob(module, undefined, { ...job([shape('a-ball', 'sdf-sphere', new THREE.Matrix4().makeScale(30, 30, 30)), hole('b-hole-1', 14), hole('c-hole-2', -14)]), matrix: { pass: 'rough', millimetre: 1, pins } });
  const before = await pair({ parting: [0, 0, 1], pieces: [] }), both = before.arrangements[before.byBudget[12]];
  const upper = [2, 3].find(q => centreOf(both, q)[1] > 0);
  for (const turn of [.03, .09, .2]) {
    const r = await pair({ parting: [0, 0, 1], pieces: [{ direction: [Math.cos(turn), 0, Math.sin(turn)], anchor: centreOf(both, upper) }] }), a = r.arrangements[r.byBudget[12]];
    const other = a.roles.findIndex((role, q) => role === -1 && centreOf(a, q)[1] < 0);
    assert(other >= 0, `turn ${turn}: ${a.roles}`);
    assert.deepEqual(pullOf(a, other).map(v => Math.round(v * 1e6) / 1e6), [1, 0, 0], `turn ${turn}`);
    assert.equal(a.shapes[other].held, 0, `turn ${turn}`);
  }
});

test('a pull that follows its paint settles: what a quick check chooses a fine one may better once, and neither then changes it again', async () => {
  const module = await wasm();
  const run = (pins, pass) => executeMatrixJob(module, undefined, { ...job([ball(), holeX()], pass), matrix: { pass, millimetre: 1, pins } });
  // A band painted round the ball's waist onto the hole's piece: more than any one pull releases.
  const band = Array.from({ length: 24 }, (_, n) => [20 * Math.cos(n * Math.PI / 12), 20 * Math.sin(n * Math.PI / 12), 0]).flat();
  let pins = { parting: [0, 0, 1], pieces: [{ direction: [1, 0, 0], anchor: [14, 0, 0], follows: true }], paint: [{ role: 2, radius: 5, points: band }] };
  const keep = r => { for (const pulled of r.pulled) pins = { ...pins, pieces: pins.pieces.map((pin, n) => n === pulled.pin ? { ...pin, direction: pulled.direction } : pin) }; return r.pulled.length; };
  // As the page does: each answer's choice is kept, and the next check starts from it.
  keep(await run(pins, 'rough'));
  keep(await run(pins, 'fine'));
  const settled = pins.pieces[0].direction;
  // From there, no check moves it: not the quick one (fewer pulls to choose from), not the fine one again.
  for (const pass of ['rough', 'fine', 'rough']) {
    assert.equal(keep(await run(pins, pass)), 0, pass);
    assert.deepEqual(pins.pieces[0].direction, settled);
  }
  // The hole itself, which the paint did not touch, still releases.
  const r = await run(pins, 'fine'), a = r.arrangements[r.byBudget[12]], mine = a.roles.indexOf(2);
  assert(mine >= 0);
  const at = p => a.grid[[0, 1, 2].map(k => Math.floor((p[k] - r.origin[k]) / r.cell)).reduce((sum, c, k) => k === 0 ? c : k === 1 ? sum + r.dims[0] * c : sum + r.dims[0] * r.dims[1] * c, 0)];
  const wall = at([12, 2.9, 0]);
  assert(wall !== 255 && ((wall >> 4) & 7) <= STATE.lowDraft, `the hole's wall: label ${wall}`);
});


test('a pull of the user\'s is never taken for one of the two blocks: a quick check and a fine one keep its piece and its paint', async () => {
  const module = await wasm();
  // A ball with a hole from the top and one from the side: two pairs of blocks are about as good, and a quick
  // check and a fine one could choose differently.
  const form = () => [shape('a-ball', 'sdf-sphere', new THREE.Matrix4()),
    shape('b-hole', 'sdf-cylinder', new THREE.Matrix4().makeScale(.3, 1, .3).setPosition(0, 1.4, 0), 'subtract'),
    shape('c-hole', 'sdf-cylinder', new THREE.Matrix4().makeRotationZ(Math.PI / 2).multiply(new THREE.Matrix4().makeScale(.3, 1, .3)).setPosition(1.4, 0, 0), 'subtract')];
  const run = (pins, pass) => executeMatrixJob(module, undefined, { ...job(form(), pass), matrix: { pass, millimetre: .01, pins } });
  const pullOf = (a, q) => a.pulls.slice(q * 3, q * 3 + 3), same = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2] > 1 - 1e-6;
  // Each pass's own third piece taken up (its pull, where it stood), with a stroke for it across the ball's front.
  const points = []; for (let t = 0; t <= 10; t++) { const y = .35 - t * .07, x = -.4 + t * .06; points.push(x, y, Math.sqrt(1 - x * x - y * y)); }
  for (const from of ['rough', 'fine']) {
    const plain = await run({ pieces: [] }, from), before = plain.arrangements[plain.byBudget[12]];
    assert(before.pieces >= 3, `${from}: ${before.roles}`);
    const pin = { direction: pullOf(before, 2), anchor: before.centres.slice(6, 9), follows: true };
    for (const pass of ['rough', 'fine']) {
      const r = await run({ pieces: [pin], paint: [{ role: 2, radius: .06, points }] }, pass), a = r.arrangements[r.byBudget[r.fewest ?? 12]];
      assert(a.roles.includes(2), `pin from ${from}, ${pass} check: ${a.roles}`);
      assert(!same(pullOf(a, 0), pin.direction) && !same(pullOf(a, 1), pin.direction), `pin from ${from}, ${pass} check: a block has the user's pull`);
    }
  }
});

test('paint its pull cannot draw is shown red also where the surface turns from the pull by too little to measure', async () => {
  const module = await wasm();
  const form = () => [shape('a-ball', 'sdf-sphere', new THREE.Matrix4()),
    shape('b-hole', 'sdf-cylinder', new THREE.Matrix4().makeScale(.3, 1, .3).setPosition(0, 1.4, 0), 'subtract'),
    shape('c-hole', 'sdf-cylinder', new THREE.Matrix4().makeRotationZ(Math.PI / 2).multiply(new THREE.Matrix4().makeScale(.3, 1, .3)).setPosition(1.4, 0, 0), 'subtract')];
  const run = (pins, pass) => executeMatrixJob(module, undefined, { objects: form(), settings: { resolution: 1, decimation: 0 }, indexed: false, quality: 'export', matrix: { pass, millimetre: 0, pins } });
  const plain = await run({ pieces: [] }, 'fine'), before = plain.arrangements[plain.byBudget[12]];
  const top = [...Array(before.pieces).keys()].find(q => before.pulls[q * 3 + 1] > .99 && before.roles[q] === -1);
  assert(top !== undefined, `a piece of Matrix's own along y: ${before.roles} ${before.pulls}`);
  // A stroke for it across the ball's front, from below the middle (which a pull along y cannot draw) to above it.
  const points = [];
  for (let t = 0; t < 12; t++) { const x = -.45 + t * .8 / 11, y = -.25 + t * .45 / 11; points.push(x, y, Math.sqrt(1 - x * x - y * y)); }
  const pins = { pieces: [{ direction: before.pulls.slice(top * 3, top * 3 + 3), anchor: before.centres.slice(top * 3, top * 3 + 3), follows: true }], paint: [{ role: 2, radius: .06, points }] };
  const r = await run(pins, 'fine'), a = r.arrangements[r.byBudget[r.fewest ?? 12]], mine = a.roles.indexOf(2);
  assert(mine >= 0, String(a.roles));
  // The cells under the stroke's lower end: the user's piece, and red (not left as unresolved).
  let under = 0, red = 0;
  const [w, h] = r.dims;
  a.grid.subarray(0, w * h * r.dims[2]).forEach((label, at) => {
    if (label === 255) return;
    const x = r.origin[0] + (at % w + .5) * r.cell, y = r.origin[1] + (Math.floor(at / w) % h + .5) * r.cell, z = r.origin[2] + (Math.floor(at / (w * h)) + .5) * r.cell;
    if (z < .5 || x > -.15 || y > -.08) return;
    let near = false;
    for (let n = 0; n < points.length && !near; n += 3) near = Math.hypot(x - points[n], y - points[n + 1], z - points[n + 2]) < .04;
    if (!near) return;
    under++;
    assert.equal(label & 15, mine, `the cell at ${x}, ${y} is the user's piece`);
    if (((label >> 4) & 7) === OVERPAINTED) red++;
  });
  assert(under > 10, String(under));
  assert(red > under * .8, `${red} of ${under} cells red`);
});

test('the brush paints the surface it is on, not what lies behind it within reach: one side of a thin part, and round an edge', async () => {
  const { paintedBy } = await load('matrix-job');
  // A thin sheet: two faces 0.3 apart, points 1 apart, facing away from each other.
  const points = [];
  for (let x = 0; x < 12; x++) for (let y = 0; y < 12; y++) { points.push(x, y, 0, 0, 0, 1); points.push(x, y, -.3, 0, 0, -1); }
  const sheet = Float32Array.from(points), front = i => sheet[i * 6 + 5] > 0;
  // A stroke along the front face, its brush twice the points' spacing: far wider than the sheet is thick.
  const painted = paintedBy([{ role: 0, radius: 2, points: [3, 5, 0, 4.5, 5, 0, 6, 5, 0, 7.5, 5, 0] }], sheet, 1, () => true);
  let near = 0, far = 0;
  painted.forEach((role, i) => { if (role >= 0) { if (front(i)) near++; else far++; } });
  assert(near > 20, String(near));
  assert.equal(far, 0, 'nothing on the far face is painted');
  // The same stroke begun on the far face paints that face alone.
  const behind = paintedBy([{ role: 0, radius: 2, points: [3, 5, -.3, 4.5, 5, -.3] }], sheet, 1, () => true);
  behind.forEach((role, i) => { if (role >= 0) assert(!front(i)); });
  assert(behind.some(role => role >= 0));
  // Round a square edge the brush still paints both faces: they do not face away from each other.
  const corner = [];
  for (let a = 0; a < 8; a++) for (let y = 0; y < 8; y++) { corner.push(a, y, 0, 0, 0, 1); corner.push(8, y, -a - .5, 1, 0, 0); }
  const edge = Float32Array.from(corner), round = paintedBy([{ role: 0, radius: 2, points: [7, 4, 0] }], edge, 1, () => true);
  let top = 0, side = 0;
  round.forEach((role, i) => { if (role >= 0) { if (edge[i * 6 + 5] > 0) top++; else side++; } });
  assert(top > 0 && side > 0, `${top} on the top face, ${side} on the side`);
});

test('Detail: Fine checks about four times the points on a grid twice as fine, and finds the same pieces; a rough pass is the same at either Detail', { timeout: 180_000 }, async () => {
  const run = (pass, detail) => executeMatrixJob(module, undefined, { ...job([ball(), holeX(), holeZ()], pass), matrix: { pass, millimetre: 1, ...(detail ? { detail } : {}) } });
  let module = await wasm();
  const normal = await run('fine');
  module = await wasm();
  const fine = await run('fine', 'fine');
  // Normal says nothing of Detail (its answer is what it was before there was a choice); Fine says so.
  assert.equal('detail' in normal, false); assert.equal(fine.detail, 'fine');
  // Half the spacing: about four times the points, and cells half the size.
  assert(Math.abs(fine.spacing / normal.spacing - .5) < 1e-9, `spacing ${normal.spacing} and ${fine.spacing}`);
  assert(fine.points > normal.points * 3.6 && fine.points < normal.points * 4.4, `${normal.points} and ${fine.points} points`);
  assert.equal(normal.cell, normal.spacing); assert.equal(fine.cell, fine.spacing);
  assert(fine.dims.every((n, k) => n >= normal.dims[k] * 1.8 && n <= normal.dims[k] * 2.1), `dims ${normal.dims} and ${fine.dims}`);
  // The grid within its limits: 320 cells a side, and 24 million bytes in the display's texture (three a cell).
  const cells = fine.dims[0] * fine.dims[1] * fine.dims[2];
  assert(Math.max(...fine.dims) <= 320 && cells * 3 <= 24_000_000, `dims ${fine.dims}`);
  for (const arrangement of fine.arrangements) { assert.equal(arrangement.grid.length, cells); assert.equal(arrangement.edge.length, 2 * cells); }
  // The same answer: two blocks leave a hole trapped, three pieces nothing, the third pulled along that hole.
  assert.deepEqual([fine.fewest, fine.arrangements.length, fine.byBudget], [normal.fewest, normal.arrangements.length, normal.byBudget]);
  assert.equal(fine.fewest, 3);
  const three = r => r.arrangements[r.byBudget[3]];
  assert.equal(three(fine).pieces, 3); assert.equal(three(fine).counts.trapped, 0, JSON.stringify(three(fine).counts));
  assert(fine.arrangements[0].counts.trapped > 0);
  // (The two holes are alike, so either may be the one the two blocks part along: the third piece is pulled along the other.)
  for (const r of [normal, fine]) {
    const pulls = three(r).pulls, parted = along(pulls, 0) ? 0 : 2;
    assert(along(pulls, parted), `pulls ${pulls.map(v => v.toFixed(2))}`);
    assert(Math.abs(pulls[6 + 2 - parted]) > .9, `third pull ${pulls.slice(6).map(v => v.toFixed(2))}`);
  }
  // Each state's share of the surface is about the same (clear to within a fiftieth of the whole).
  const share = (r, state) => three(r).counts[state] / r.points;
  assert(Math.abs(share(fine, 'clear') - share(normal, 'clear')) < .02, `clear ${share(normal, 'clear')} and ${share(fine, 'clear')}`);
  // The smallest piece is a size, not a number of points: each piece is about the same share of the surface.
  // (The two blocks by size, whichever hole they part along; the hole's piece last.)
  const shares = r => { const sizes = new Array(3).fill(0); for (const label of three(r).grid) if (label !== 255) sizes[label & 15]++; const all = sizes.reduce((a, b) => a + b); return [...sizes.slice(0, 2).sort((a, b) => a - b), sizes[2]].map(n => n / all); };
  shares(fine).forEach((part, k) => assert(Math.abs(part - shares(normal)[k]) < .03, `shares ${shares(normal)} and ${shares(fine)}`));
  // A rough pass takes no notice of Detail.
  module = await wasm();
  const rough = await run('rough');
  module = await wasm();
  const roughAtFine = await run('rough', 'fine');
  assert.equal('detail' in roughAtFine, false);
  assert.deepEqual([roughAtFine.points, roughAtFine.spacing, roughAtFine.cell, roughAtFine.dims], [rough.points, rough.spacing, rough.cell, rough.dims]);
  assert.deepEqual(roughAtFine.arrangements.map(a => [a.grid, a.edge, a.pulls, a.counts]), rough.arrangements.map(a => [a.grid, a.edge, a.pulls, a.counts]));
});

test('the grid of labels keeps to its limits: 160 cells a side unless more are allowed, and eight million cells in all, by coarser cells', () => {
  // A row of points 400 spacings long.
  const row = Float32Array.from({ length: 401 * 6 }, (_, n) => n % 6 === 0 ? Math.floor(n / 6) : n % 6 === 5 ? 1 : 0);
  const plain = nearestGrid(row, 1, [0, 0, 0], [400, 0, 0]);
  assert(plain.cell > 1 && Math.max(...plain.dims) <= 160, `cell ${plain.cell}, dims ${plain.dims}`);
  // (Each cell along the row has a point near, coarser though it is.)
  for (let x = 2; x < plain.dims[0] - 2; x++) assert(plain.nearest[x + plain.dims[0] * (2 + plain.dims[1] * 2)] >= 0, `cell ${x}`);
  // Twice as many allowed, as at Detail: Fine: finer cells, within that.
  const finer = nearestGrid(row, 1, [0, 0, 0], [400, 0, 0], 320);
  assert(finer.cell < plain.cell && Math.max(...finer.dims) > 160 && Math.max(...finer.dims) <= 320, `cell ${finer.cell}, dims ${finer.dims}`);
  // A box 226 spacings each way is within 320 a side but would be twelve million cells: its cells are coarsened.
  const corners = Float32Array.from([0, 0, 0, 0, 0, 1, 226, 226, 226, 0, 0, 1]);
  const box = nearestGrid(corners, 1, [0, 0, 0], [226, 226, 226], 320);
  assert(box.cell > 1 && box.dims[0] * box.dims[1] * box.dims[2] <= 8_000_000, `cell ${box.cell}, dims ${box.dims}`);
  assert.equal(box.nearest.length, box.dims[0] * box.dims[1] * box.dims[2]);
  // And one that fits is left at its spacing.
  const small = nearestGrid(corners, 1, [0, 0, 0], [150, 150, 150], 320);
  assert.equal(small.cell, 1);
});

// The seams between the pieces (src/matrix-seams.ts; docs/matrix-seams.md, step 1), as a whole job answers them.
test('Seams: worked out only where asked, on a fine pass, for every arrangement; the rest of the answer is the same; they survive the way to the page', { timeout: 240_000 }, async () => {
  const { seamCounts, seamsSaid, FIN, MEET, SEAM } = await load('matrix-seams');
  const run = async (pass, seams) => executeMatrixJob(await wasm(), undefined, { ...job([ball(), holeX(), holeZ()], pass), matrix: { pass, millimetre: 1, ...(seams ? { seams: true } : {}) } });
  const plain = await run('fine', false), found = await run('fine', true);
  // Not asked: nothing of seams in the answer, as before there were any.
  assert.equal('seamWall' in plain, false);
  for (const arrangement of plain.arrangements) assert.equal('seams' in arrangement, false);
  assert.equal('seams' in plain.timings, false);
  // Asked: the same pieces, labels and counts, and each arrangement's seams besides, reaching to the 25 mm wall.
  assert.equal(found.seamWall, 25);
  assert.equal(found.arrangements.length, plain.arrangements.length); assert.deepEqual(found.byBudget, plain.byBudget);
  found.arrangements.forEach((arrangement, n) => {
    const { seams, ...rest } = arrangement, was = plain.arrangements[n];
    assert.deepEqual(rest, was, `arrangement ${n}`);
    const fins = seams.fins.length / FIN;
    assert.ok(seams.fins instanceof Float32Array && seams.of instanceof Uint8Array && seams.next instanceof Int32Array);
    assert.equal(seams.of.length, fins * 2); assert.equal(seams.next.length, fins);
    assert.equal(seams.pairs.reduce((sum, pair) => sum + pair[2], 0), fins);
    for (let f = 0; f < fins; f++) {
      // Each fin on the form (within a spacing of the ball, or in a hole), its directions unit and square to each other, between two of this arrangement's pieces.
      const at = seams.fins.subarray(f * FIN, f * FIN + 3), t = seams.fins.subarray(f * FIN + 3, f * FIN + 6), r = seams.fins.subarray(f * FIN + 6, f * FIN + 9);
      assert.ok(Math.hypot(...at) < 20 + found.spacing, `fin at ${[...at]}`);
      assert.ok(Math.abs(Math.hypot(...t) - 1) < 1e-4 && Math.abs(Math.hypot(...r) - 1) < 1e-4 && Math.abs(t[0] * r[0] + t[1] * r[1] + t[2] * r[2]) < 1e-4);
      assert.ok(seams.of[f * 2] < seams.of[f * 2 + 1] && seams.of[f * 2 + 1] < arrangement.pieces);
    }
  });
  // Two blocks: one seam; where it runs down the wall of the hole neither block draws, it has no draft, and says so.
  // Three pieces (the third pulled along that hole): three seams, none found without draft. (Round the hole's mouth
  // the border bends too tightly, at this Detail, for its direction to be told everywhere: those stretches are
  // not judged, shown red, and said. Never "all with draft" then.)
  const halves = found.arrangements[0], best = found.arrangements[found.byBudget[found.fewest]];
  assert.equal(seamCounts(halves.seams).seams, 1);
  assert.ok(seamCounts(halves.seams).stretches >= 1, seamsSaid(seamCounts(halves.seams)));
  assert.equal(best.pieces, 3);
  assert.equal(seamCounts(best.seams).seams, 3); assert.equal(seamCounts(best.seams).stretches, 0);
  // (How they register comes second: the blocks' seam round the ball has draft to spare for the joggle's waves;
  // the two short seams round the hole's mouth do not, and stay plain.)
  // (And the two places where both blocks and the core meet, either side of the hole's mouth: on this small ball
  // the mouth is 8 mm across and the seams round it bend away within a few millimetres, too soon for the face from
  // the meeting's shared line to be judged. Not judged, and said.)
  assert.match(seamsSaid(seamCounts(best.seams)), /^3 seams, 1 with a joggle, 2 plain, (all with draft|no stretch found without draft, \d+ stretch(es)? not judged(, 2 meetings not judged)?)$/);
  assert.deepEqual(best.seams.meetings.map(meeting => meeting.pieces), [[0, 1, 2], [0, 1, 2]]);
  assert.deepEqual(best.seams.crossings, []); assert.deepEqual(halves.seams.meetings, []);
  assert.equal(found.seamUnit, 1);
  for (const arrangement of found.arrangements) {
    const { fins, wave, spare } = arrangement.seams;
    assert.ok(wave instanceof Float32Array && wave.length === fins.length / FIN && spare instanceof Float32Array && spare.length === wave.length * 2);
    // (Waves only where a place is sound.)
    for (let f = 0; f < wave.length; f++) if (wave[f] !== 0) assert.ok(fins[f * FIN + 9] >= 0 && Math.abs(wave[f]) <= 1);
  }
  // (The seam between the two blocks, round the ball, is judged all the way and has its draft; but for the places
  // by a meeting that could not be judged, within six spacings of it, which are red for that and nothing else.)
  for (let f = 0; f < best.seams.fins.length / FIN; f++) if (best.seams.of[f * 2] === 0 && best.seams.of[f * 2 + 1] === 1 && Math.hypot(...best.seams.fins.subarray(f * FIN, f * FIN + 3)) > 19) {
    const by = best.seams.meetings.some(meeting => meeting.state === MEET.unjudged && Math.hypot(...[0, 1, 2].map(k => best.seams.fins[f * FIN + k] - meeting.at[k])) <= 6 * found.spacing);
    if (by) assert.equal(best.seams.why[f], SEAM.unmet, `fin ${f}`); else assert.ok(best.seams.fins[f * FIN + 9] > 0, `fin ${f}`);
  }
  // What they cost: a small part of the check.
  assert.ok(found.timings.seams < found.ms * .1, `seams ${found.timings.seams} ms of ${found.ms}`);
  // The way to the page, as the worker sends it (sdf-worker.ts: the arrays handed over, not copied): all there on arrival.
  const waves = found.arrangements.map(arrangement => [...arrangement.seams.wave]);
  const sent = structuredClone(found, { transfer: found.arrangements.flatMap(arrangement => [arrangement.seams.fins.buffer, arrangement.seams.of.buffer, arrangement.seams.next.buffer, arrangement.seams.spare.buffer, arrangement.seams.wave.buffer]) });
  sent.arrangements.forEach((arrangement, n) => {
    assert.ok(arrangement.seams.fins instanceof Float32Array && arrangement.seams.fins.length > 0);
    assert.equal(arrangement.seams.fins.length, arrangement.seams.next.length * FIN);
    assert.deepEqual(arrangement.seams.pairs, found.arrangements[n].seams.pairs);
    assert.deepEqual([...arrangement.seams.wave], waves[n]);
  });
  // A rough pass never has them, asked or not: its points stand too far apart to say which way a border runs.
  const rough = await run('rough', true);
  assert.equal('seamWall' in rough, false);
  for (const arrangement of rough.arrangements) assert.equal('seams' in arrangement, false);
  // And a ball in two blocks: one seam, with draft all round.
  const whole = await executeMatrixJob(await wasm(), undefined, { ...job([ball()], 'fine'), matrix: { pass: 'fine', millimetre: 1, seams: true } });
  assert.equal(seamsSaid(seamCounts(whole.arrangements[0].seams)), '1 seam with a joggle, all with draft');
  // Asked with waves too steep for any seam, or of no height: the same seam, plain. A size that is no size: the guess.
  const steep = await executeMatrixJob(await wasm(), undefined, { ...job([ball()], 'fine'), matrix: { pass: 'fine', millimetre: 1, seams: true, joggle: { land: 4, pitch: 10, height: 40, relief: .2 } } });
  assert.equal(seamsSaid(seamCounts(steep.arrangements[0].seams)), '1 seam, plain, all with draft');
  const flat = await executeMatrixJob(await wasm(), undefined, { ...job([ball()], 'fine'), matrix: { pass: 'fine', millimetre: 1, seams: true, joggle: { land: 4, pitch: 30, height: 0, relief: .2 } } });
  assert.equal(seamsSaid(seamCounts(flat.arrangements[0].seams)), '1 seam, plain, all with draft');
  const odd = await executeMatrixJob(await wasm(), undefined, { ...job([ball()], 'fine'), matrix: { pass: 'fine', millimetre: 1, seams: true, joggle: { land: -3, pitch: NaN, height: 'tall' } } });
  assert.deepEqual([...odd.arrangements[0].seams.wave], [...whole.arrangements[0].seams.wave]);
});

// The exploded view's patches (docs/matrix-blocks.md, step 1; src/matrix-explode.ts).
test('Patches: carried only where asked, on a fine pass: the check\'s points and each arrangement\'s pieces for them; the rest of the answer is the same', { timeout: 240_000 }, async () => {
  const run = async (pass, patches) => executeMatrixJob(await wasm(), undefined, { ...job([ball(), holeX(), holeZ()], pass), matrix: { pass, millimetre: 1, solids: true, ...(patches ? { patches: true } : {}) } });
  const plain = await run('fine', false), found = await run('fine', true), rough = await run('rough', true);
  // Not asked, or a rough pass: nothing of patches in the answer.
  assert.equal('patches' in plain, false); assert.equal('patches' in rough, false);
  for (const arrangement of [...plain.arrangements, ...rough.arrangements]) assert.equal('body' in arrangement, false);
  // Asked: the points the check looked at (position and unit normal), and for every arrangement each point's piece.
  assert.ok(found.patches instanceof Float32Array); assert.equal(found.patches.length, found.points * 6);
  for (let i = 0; i < found.points; i++) {
    const at = found.patches.subarray(i * 6, i * 6 + 3), normal = found.patches.subarray(i * 6 + 3, i * 6 + 6);
    assert.ok(Math.hypot(...at) < 20.5, `point at ${[...at]}`); assert.ok(Math.abs(Math.hypot(...normal) - 1) < 1e-3);
  }
  assert.equal(found.arrangements.length, plain.arrangements.length); assert.deepEqual(found.byBudget, plain.byBudget);
  found.arrangements.forEach((arrangement, n) => {
    const { body, removal, ...rest } = arrangement, { removal: was, ...before } = plain.arrangements[n];
    // (The check of the solid pieces carries its own timings: everything else of it is the same.)
    assert.deepEqual(rest, before, `arrangement ${n}`);
    assert.deepEqual(removal && { ...removal, timings: 0 }, was && { ...was, timings: 0 });
    assert.ok(body instanceof Uint8Array); assert.equal(body.length, found.points);
    // Every piece has points, none is of a piece the arrangement has not, and each piece's points face its pull
    // taken together (they are the surface it draws; a core's lie mostly along its pull, on the hole's wall).
    const count = new Array(arrangement.pieces).fill(0), facing = new Array(arrangement.pieces).fill(0);
    for (let i = 0; i < found.points; i++) {
      const k = body[i]; assert.ok(k < arrangement.pieces); count[k]++;
      facing[k] += found.patches[i * 6 + 3] * arrangement.pulls[k * 3] + found.patches[i * 6 + 4] * arrangement.pulls[k * 3 + 1] + found.patches[i * 6 + 5] * arrangement.pulls[k * 3 + 2];
    }
    count.forEach((points, k) => { assert.ok(points > 0, `piece ${k + 1} has points`); assert.ok(facing[k] > 0, `piece ${k + 1} faces its pull`); });
  });
  // They survive the way to the page (a worker's answer is copied or handed over, as these are).
  const copy = structuredClone(found, { transfer: [found.patches.buffer, ...found.arrangements.map(arrangement => arrangement.body.buffer)] });
  assert.equal(copy.patches.length, copy.points * 6); assert.equal(copy.arrangements[0].body.length, copy.points);
});

// The wall, as a shell on each piece (docs/matrix-blocks.md, step 2; src/matrix-wall.ts).
test('Walls: carried only where asked, with the patches, on the arrangement checked as solids; the rest of the answer is the same; a narrow hole is solid or flagged, never silently thin', { timeout: 240_000 }, async () => {
  const { wallSaid } = await load('matrix-wall');
  const run = async (pass, more) => executeMatrixJob(await wasm(), undefined, { ...job([ball(), holeX(), holeZ()], pass), matrix: { pass, millimetre: 1, solids: true, ...more } });
  const patched = await run('fine', { patches: true }), walled = await run('fine', { patches: true, walls: true }), rough = await run('rough', { patches: true, walls: true });
  // Not asked, or a rough pass: nothing of the wall in the answer. (Without the patches it is not made either: matrix-job.ts asks for both.)
  for (const answer of [patched, rough]) for (const arrangement of answer.arrangements) assert.equal('walls' in arrangement, false);
  // Asked: only the arrangement checked as solids carries it; everything else is as without.
  const checked = walled.arrangements.filter(arrangement => arrangement.walls);
  assert.equal(checked.length, 1); assert.ok(checked[0].removal);
  walled.arrangements.forEach((arrangement, n) => {
    const { walls: _walls, removal, ...rest } = arrangement, { removal: was, ...before } = patched.arrangements[n];
    assert.deepEqual(rest, before, `arrangement ${n}`);
    assert.deepEqual(removal && { ...removal, timings: 0 }, was && { ...was, timings: 0 });
  });
  const walls = checked[0].walls, pieces = checked[0].pieces;
  assert.equal(walls.wall, 25); assert.equal(walls.least, 15); assert.equal(walls.shells.length, pieces);
  // The holes are 6 mm across, and two pieces meet down each one's wall or round its floor: where they do, the
  // plaster each has to the middle between them is far under 15 mm, and it is said; where one piece lines a hole
  // all round, it is a core.
  const thin = walls.pairs.filter(pair => pair[3] > 0);
  assert.ok(thin.length > 0, 'no thin wall where pieces meet in the holes');
  assert.ok(Math.min(...thin.map(pair => pair[2])) < 4);
  const said = wallSaid(walls);
  if (thin.length) { assert.match(said, /under 15 mm between pieces/); assert.doesNotMatch(said, /all round/); }
  for (const [a, b] of thin) assert.ok(walls.why[a] && walls.why[b], 'a piece with a thin wall is in doubt');
  // Each shell that is drawn: finite corners, a colour a corner.
  for (const shell of walls.shells) if (shell) {
    assert.equal(shell.positions.length, shell.triangles * 9); assert.equal(shell.colours.length, shell.triangles * 9);
    assert.ok(shell.positions.every(Number.isFinite));
  }
  // A ball alone, two blocks: since step 3, chamfered blocks round it, with the full wall all round.
  const whole = await executeMatrixJob(await wasm(), undefined, { ...job([ball()], 'fine'), matrix: { pass: 'fine', millimetre: 1, solids: true, patches: true, walls: true } });
  assert.equal(wallSaid(whole.arrangements.find(arrangement => arrangement.walls).walls), 'Wall: two chamfered blocks, 90 × 90 mm across, 45 and 45 mm tall; their outsides meet nothing as they come off; 25 mm all round');
  // They survive the way to the page.
  const copy = structuredClone(walled, { transfer: walls.shells.filter(Boolean).flatMap(shell => [shell.positions.buffer, shell.colours.buffer]) });
  assert.equal(copy.arrangements.find(arrangement => arrangement.walls).walls.shells.filter(Boolean).length, walls.shells.filter(Boolean).length);
  console.log(`walls: ${walled.points} points; ${JSON.stringify(walls.timings)}; ${walls.shells.reduce((sum, shell) => sum + (shell?.triangles ?? 0), 0)} triangles; ${wallSaid(walls)}`);
});

// The blocks (docs/matrix-blocks.md, step 3; src/matrix-blocks.ts): two pieces asked for their wall are chamfered blocks.
test('Blocks: two pieces asked for their wall are chamfered blocks, checked on their outsides; the arrangement\'s own answer is the same; three pieces stay shells', { timeout: 240_000 }, async () => {
  const { wallSaid } = await load('matrix-wall');
  const run = async more => executeMatrixJob(await wasm(), undefined, { ...job([ball()], 'fine'), matrix: { pass: 'fine', millimetre: 1, solids: true, patches: true, ...more } });
  const patched = await run({}), walled = await run({ walls: true });
  const n = walled.arrangements.findIndex(arrangement => arrangement.walls), arrangement = walled.arrangements[n], walls = arrangement.walls;
  assert.equal(arrangement.pieces, 2);
  assert.deepEqual(walls.blocks.made, true);
  // (A ball 40 across: the box 40 and two walls across, each block half the ball and a wall tall.)
  for (const across of walls.blocks.across) assert.ok(Math.abs(across - 90) < 1.5, `${across}`);
  for (const tall of walls.blocks.tall) assert.ok(Math.abs(tall - 45) < 1.5, `${tall}`);
  // The blocks' answer goes with the wall; the arrangement's own is the check's, the same as without.
  assert.ok(walls.removal.outsides); assert.deepEqual(walls.removal.outsides.stopped, [0, 0]); assert.equal(walls.removal.anyOrder, arrangement.removal.anyOrder);
  assert.deepEqual({ ...arrangement.removal, timings: 0 }, { ...patched.arrangements[n].removal, timings: 0 });
  assert.equal(walls.shells.length, 2);
  for (const shell of walls.shells) { assert.ok(shell.triangles > 1000); assert.ok(shell.positions.every(Number.isFinite)); }
  // Their clamp lugs come with them (docs/matrix-mother.md, step 2, pick 19): a box 90 across, a rim of about 340 mm,
  // so four, one on each side, each block's own; the page draws them only with the Mother tick on.
  assert.equal(walls.lugs.placed, 4); assert.equal(walls.lugs.wanted, 4); assert.equal(walls.lugs.steep, 0);
  for (const shell of walls.lugs.shells) { assert.ok(shell.triangles > 1000); assert.ok(shell.positions.every(Number.isFinite)); }
  // The pour opening's spare (docs/matrix-mother.md, step 3) only with the Mother tick (pick 29): none with the wall
  // alone; asked with the tick, carved into both blocks, their parting standing up through the ball's top, and the
  // blocks and their check as without it.
  assert.equal(walls.spare, undefined);
  const poured = (await run({ walls: true, mother: true })).arrangements[n].walls;
  assert.deepEqual({ ...poured.removal, timings: 0, outsides: { ...poured.removal.outsides, timings: 0 } }, { ...walls.removal, timings: 0, outsides: { ...walls.removal.outsides, timings: 0 } });
  { const walls = poured;
  // parting standing up through the ball's top; drawn only with the Mother tick.
  assert.equal(walls.spare.carved, true); assert.deepEqual(walls.spare.pieces, [0, 1]);
  for (const k of [0, 1]) { assert.ok(walls.spare.cut[k] > 0 && walls.spare.cut[k] < walls.shells[k].triangles); assert.ok(walls.spare.shells[k].triangles > 100 && walls.spare.shells[k].positions.every(Number.isFinite)); } }
  // Three pieces (the ball with two holes): no blocks (since step 4, backs: the test below).
  const three = await executeMatrixJob(await wasm(), undefined, { ...job([ball(), holeX(), holeZ()], 'fine'), matrix: { pass: 'fine', millimetre: 1, solids: true, patches: true, walls: true } });
  const shells = three.arrangements.find(each => each.walls);
  assert.equal(shells.pieces, 3); assert.equal(shells.walls.blocks, undefined); assert.ok(shells.walls.backs);
  console.log(`blocks: ${walled.points} points; ${JSON.stringify(walls.timings)}; ${walls.shells.reduce((sum, shell) => sum + (shell?.triangles ?? 0), 0)} triangles; ${wallSaid(walls)}`);
});

// The backs (docs/matrix-blocks.md, step 4; src/matrix-backs.ts): three pieces or more asked for their wall have backs
// with buttons for a mother mould, and the check of the solid pieces is run on them.
test('Backs: three pieces asked for their wall have backs with buttons, checked with them; the arrangement\'s own answer is the same; the buttons\' size as asked', { timeout: 240_000 }, async () => {
  const { wallSaid } = await load('matrix-wall');
  const { solidsSaid } = await load('matrix-line');
  const run = async more => executeMatrixJob(await wasm(), undefined, { ...job([ball(), holeX(), holeZ()], 'fine'), matrix: { pass: 'fine', millimetre: 1, solids: true, patches: true, ...more } });
  const patched = await run({}), walled = await run({ walls: true }), sized = await run({ walls: true, buttons: { across: 16, deep: 3 } });
  const n = walled.arrangements.findIndex(arrangement => arrangement.walls), arrangement = walled.arrangements[n], walls = arrangement.walls;
  assert.equal(arrangement.pieces, 3);
  // The mother mould lifts along one of the scene's axes, and each piece has at most two buttons, 20 across and 5 deep.
  assert.ok([0, 1, 2].includes(walls.backs.lift));
  assert.equal(walls.backs.buttons.length, 3); assert.ok(walls.backs.buttons.every(count => count >= 0 && count <= 2)); assert.ok(walls.backs.buttons.some(count => count > 0));
  assert.equal(walls.backs.across, 20); assert.equal(walls.backs.deep, 5);
  assert.equal(sized.arrangements[n].walls.backs.across, 16); assert.equal(sized.arrangements[n].walls.backs.deep, 3);
  // The backs' answer goes with the wall; the arrangement's own is the check's, the same as without.
  assert.ok(walls.removal.backs); assert.equal(walls.removal.backs.pieces, 3);
  assert.deepEqual({ ...arrangement.removal, timings: 0 }, { ...patched.arrangements[n].removal, timings: 0 });
  assert.equal(arrangement.removal.backs, undefined);
  // (Nothing new is found on this form: the backs only add, and the answer is the check's own.)
  assert.equal(walls.removal.anyOrder, arrangement.removal.anyOrder);
  assert.match(wallSaid(walls), /^Wall: backs for a mother mould in two parts lifting off (left and right|up and down|front and back); /);
  assert.match(solidsSaid(walls.removal), /^Solid pieces with their backs: /);
  for (const shell of walls.shells) if (shell) { assert.ok(shell.triangles > 500); assert.ok(shell.positions.every(Number.isFinite)); }
  console.log(`backs: ${walled.points} points; ${JSON.stringify(walls.timings)}; ${walls.shells.reduce((sum, shell) => sum + (shell?.triangles ?? 0), 0)} triangles; ${wallSaid(walls)}`);
});

// The mother mould (docs/matrix-mother.md, step 1; src/matrix-mother.ts): asked with the wall, its two halves over the
// backs of three pieces or more; nothing of it otherwise, and the check's answers the same either way.
test('Mother: asked with the wall, three pieces have its two halves over their backs, each closed and sized, with keys and clamp lugs; nothing otherwise; the answers the same', { timeout: 240_000 }, async () => {
  const { motherSaid, motherPoseFit } = await load('matrix-mother'), { spareSaid } = await load('matrix-spare');
  const run = async more => executeMatrixJob(await wasm(), undefined, { ...job([ball(), holeX(), holeZ()], 'fine'), matrix: { pass: 'fine', millimetre: 1, solids: true, patches: true, walls: true, ...more } });
  for (const detail of [undefined, 'fine']) {
    const plain = await run(detail ? { detail } : {}), mothered = await run({ mother: true, ...(detail ? { detail } : {}) });
    const n = mothered.arrangements.findIndex(arrangement => arrangement.walls), walls = mothered.arrangements[n].walls, mother = walls.mother;
    assert.equal(plain.arrangements[n].walls.mother, undefined);
    assert.equal(mother.made, true); assert.equal(mother.lift, walls.backs.lift);
    // (The check's answers, and the backs' and their check, are as without it.)
    assert.deepEqual({ ...mothered.arrangements[n].removal, timings: 0 }, { ...plain.arrangements[n].removal, timings: 0 });
    assert.deepEqual({ ...walls.removal, timings: 0, backs: { ...walls.removal.backs, timings: 0 } }, { ...plain.arrangements[n].walls.removal, timings: 0, backs: { ...plain.arrangements[n].walls.removal.backs, timings: 0 } });
    for (const half of mother.halves) {
      assert.ok(half.triangles > 1000 && half.positions.every(Number.isFinite));
      // (Each edge met once each way: closed.)
      const edges = new Map(), key = (t, c) => Array.from(half.positions.subarray(t * 9 + c * 3, t * 9 + c * 3 + 3), v => v.toFixed(4)).join(',');
      for (let t = 0; t < half.triangles; t++) for (let c = 0; c < 3; c++) { const e = `${key(t, c)}>${key(t, (c + 1) % 3)}`; edges.set(e, (edges.get(e) ?? 0) + 1); }
      for (const [e, count] of edges) { const [a, b] = e.split('>'); assert.ok(count === 1 && edges.get(`${b}>${a}`) === 1, `half open at ${e}`); }
    }
    assert.equal(mother.halves[0].buttons + mother.halves[1].buttons, walls.backs.buttons.reduce((sum, count) => sum + count, 0));
    // Step 2: its three keys and its clamp lugs, at least four, in pairs; the same at either Detail (the plan is the same).
    assert.equal(mother.keys.length / 3, 3);
    assert.ok(mother.lugs.length / 8 >= 4 && mother.lugsSteep === 0 && mother.lugs.length / 8 === mother.lugsWanted);
    assert.match(motherSaid(mother, 1), /; 3 keys between the halves, \d+ clamp lugs in opposite pairs; /);
    // Step 3: the pour opening's spare carved into the pieces it crosses (it comes with the backs, with or without the
    // tick), and the hole over it through the halves.
    assert.ok(walls.spare.carved && walls.spare.pieces.length >= 1); assert.equal(plain.arrangements[n].walls.spare, undefined);
    // (After review.) With the tick off, nothing of the spare's work: asked again after a check with it, the wall alone is
    // the same, byte for byte: the check, its order and doubt, the buttons, the shells.
    const again = (await run(detail ? { detail } : {})).arrangements[n].walls, before = plain.arrangements[n].walls;
    const checked = w => ({ ...w.removal, timings: 0, backs: { ...w.removal.backs, timings: 0 } });
    assert.deepEqual(checked(again), checked(before)); assert.deepEqual(again.removal.order, before.removal.order); assert.deepEqual(Array.from(again.why), Array.from(before.why));
    assert.deepEqual(again.backs, before.backs); assert.equal(again.spare, undefined);
    again.shells.forEach((shell, k) => { assert.deepEqual(shell && Array.from(shell.positions), before.shells[k] && Array.from(before.shells[k].positions)); });
    assert.equal(mother.hole.across, walls.spare.hole); assert.ok(Math.abs(walls.spare.hole - walls.spare.widest - 10) < 1e-6);
    assert.match(motherSaid(mother, 1), /; a hole \d+ mm across over the spare(, split by the parting)?; /);
    assert.match(spareSaid(walls.spare), /^Pour: opening 25 mm across at the top, spare 30 mm tall widening to 45 mm, carved into pieces? [\d, and]+; (.*; )?fills and drains$/);
    // Step 4: each half as it will print, split for the printer at the mould's size asked for (1 where not given): the
    // printing check finds little wanting support but the clamp lugs' tabs. Three times the size, each half is cut
    // into sections that each fit, and the mother mould says the size it was split for.
    assert.equal(mother.scale, 1);
    for (const half of mother.halves) {
      assert.ok(half.print && half.print.sections.length === 1 && half.print.openings >= 1, JSON.stringify(half.print?.sections.length));
      // (Where the hole over the spare notches the flange, the lift sideways here, the chamfer may leave a small place a
      // few millimetres out that wants support: named, as the line names it.)
      const others = half.print.faults.filter(fault => !fault.tab);
      assert.ok(others.length <= 2 && others.every(fault => fault.reach < 6), JSON.stringify(others));
    }
    assert.match(motherSaid(mother, 1), /; printed cavity up on a flat foot, at the model's size \(it is the wet size\) the upper half is \d+ × \d+ × \d+ mm and the lower \d+ × \d+ × \d+ mm: each fits the printer's 300 × 300 × 350 mm; (each prints without support but for its clamp lugs' tabs|the upper half would want support: past 45 degrees in [12] places? \(the widest reaching [1-5] mm out\); .*the clamp lugs' tabs)/);
    if (!detail) {
      const big = (await run({ mother: true, motherScale: 3 })).arrangements[n].walls.mother;
      assert.equal(big.scale, 3);
      for (const half of big.halves) {
        assert.ok(half.print.split && half.print.sections.length >= 2, `${half.print.sections.length} sections`);
        for (const section of half.print.sections) assert.ok(motherPoseFit(section.turns, section.tall, 1, 3).fits, `a section ${section.across} × ${section.tall} at × 3`);
      }
      assert.match(motherSaid(big, 3), /\(in \d+ sections cut along the lift, the largest \d+ × \d+ × \d+ mm, clamped along (the cut|\d+ cuts) at \d+ places\)/);
      console.log(`mother at × 3: ${big.halves.map(half => `${half.print.sections.length} sections, ${half.triangles} triangles`).join('; ')}; ${motherSaid(big, 3)}`);
    }
    console.log(`mother (${detail ?? 'normal'}): ${mothered.points} points; mother ${Math.round(walls.timings.mother)} ms of walls ${JSON.stringify(Object.fromEntries(Object.entries(walls.timings).map(([k, v]) => [k, Math.round(v)])))}; spare ${Math.round(walls.timings.spare)} ms; fine check ${Math.round(mothered.ms)} ms against ${Math.round(plain.ms)} without; triangles ${mother.halves.map(half => half.triangles).join(' + ')} (${(mother.halves.reduce((sum, half) => sum + half.positions.byteLength + half.colours.byteLength + half.kinds.byteLength, 0) / 1e6).toFixed(2)} MB); ${motherSaid(mother, 1 / .93)}`);
  }
});

// The Seams tick only shows the seams: the check of the solid pieces and the wall work out the same seams with it or
// without (matrix-job.ts `seamsOf`), so the wall (blocks or backs, and the mother mould) is the same either way. The
// page therefore asks for no wall again when the tick changes, and Make blocks does not refuse a set for it.
test('Walls: the same with the Seams tick as without it, backs, mother mould and all', { timeout: 600_000 }, async () => {
  const drop = value => ArrayBuffer.isView(value) || value === null || typeof value !== 'object' ? value
    : Array.isArray(value) ? value.map(drop) : Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'timings').map(([key, each]) => [key, drop(each)]));
  const run = async more => executeMatrixJob(await wasm(), undefined, { ...job([ball(), holeX(), holeZ()], 'fine'), matrix: { pass: 'fine', millimetre: 1, solids: true, patches: true, walls: true, mother: true, ...more } });
  const plain = await run({}), seamed = await run({ seams: true });
  const n = plain.arrangements.findIndex(each => each.walls);
  assert.ok(n >= 0 && plain.arrangements[n].walls.backs?.made, 'backs to compare');
  assert.ok(plain.arrangements[n].walls.mother?.made, 'a mother mould to compare');
  assert.equal(seamed.arrangements.findIndex(each => each.walls), n);
  assert.ok(seamed.arrangements[n].seams, 'the tick brought the seams');
  assert.deepEqual(drop(seamed.arrangements[n].walls), drop(plain.arrangements[n].walls));
  assert.deepEqual(drop(seamed.arrangements[n].removal), drop(plain.arrangements[n].removal));
});
