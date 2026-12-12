import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Matrix's turned pulls (src/matrix-pins.ts) and the geometry of dragging an
// arrow (src/matrix-arrows.ts).
const { normalizePins, pinsKey, pullsKey, apart, seamsAway, hasPins, snapPull, acrossPull, withoutPieces, lockedOnly, fillStrokes, NO_PINS, MOST_PINS } = await load('matrix-pins');
const { handleAt, headOnScreen, pullFromRay, hiddenByLabels } = await load('matrix-arrows');

test('pins are read with unit directions; what cannot be read is left out', () => {
  assert.equal(normalizePins(undefined), NO_PINS);
  assert.equal(normalizePins({ parting: [0, 0, 0], pieces: [{ direction: [1, 0, 0] }] }), NO_PINS);
  const pins = normalizePins({ parting: [0, 0, 2], pieces: [{ direction: [3, 0, 4], anchor: [1, 2, 3] }, { direction: ['x', 0, 0], anchor: [0, 0, 0] }, 7] });
  assert.deepEqual(pins, { parting: [0, 0, 1], pieces: [{ direction: [.6, 0, .8], anchor: [1, 2, 3] }] });
  assert(hasPins(pins) && !hasPins(NO_PINS));
  assert.notEqual(pinsKey(pins), pinsKey({ ...pins, parting: [0, 1, 0] }));
  assert.equal(pinsKey(NO_PINS), '');
  assert.equal(normalizePins({ pieces: Array.from({ length: 30 }, () => ({ direction: [1, 0, 0], anchor: [0, 0, 0] })) }).pieces.length, MOST_PINS);
});

test('Shift snaps a pull to the square directions and the 45-degree steps between them', () => {
  assert.deepEqual(snapPull([.1, .98, -.05]), [0, 1, 0]);
  const edge = snapPull([.7, .6, .05]);
  assert(Math.abs(edge[0] - Math.SQRT1_2) < 1e-9 && Math.abs(edge[1] - Math.SQRT1_2) < 1e-9 && edge[2] === 0);
  const corner = snapPull([-.5, .6, .62]);
  assert(corner.every(v => Math.abs(Math.abs(v) - 1 / Math.sqrt(3)) < 1e-9) && corner[0] < 0);
});

test('an arrow\'s tip follows the pointer on the ball it sweeps, and past its edge points to the edge', () => {
  const camera = new THREE.PerspectiveCamera(40, 1.5, .1, 100);
  camera.position.set(0, 0, 10); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(); camera.updateProjectionMatrix();
  const centre = new THREE.Vector3(0, 0, 0), ray = new THREE.Raycaster();
  // Straight at the middle: the pull points at the viewer.
  ray.setFromCamera(new THREE.Vector2(0, 0), camera);
  assert(pullFromRay(ray.ray, centre, 2).distanceTo(new THREE.Vector3(0, 0, 1)) < 1e-6);
  // To the right of the middle, inside the ball: toward the viewer and to the right.
  ray.setFromCamera(new THREE.Vector2(.2, 0), camera);
  const right = pullFromRay(ray.ray, centre, 2);
  assert(right.x > .3 && right.z > .5 && Math.abs(right.y) < 1e-6 && Math.abs(right.length() - 1) < 1e-9);
  // Far past the ball's edge: sideways, at the edge as the viewer sees it (square to the pointer's ray).
  ray.setFromCamera(new THREE.Vector2(.9, 0), camera);
  const edge = pullFromRay(ray.ray, centre, 2);
  assert(edge.x > .85 && edge.z > 0 && Math.abs(edge.length() - 1) < 1e-9 && Math.abs(edge.dot(ray.ray.direction)) < 1e-9);
  // A press on an arrow's head finds it; one beside it does not; of two under the pointer, the nearer.
  const handle = (role, x, z) => ({ role, piece: role, centre: new THREE.Vector3(x, 0, z), direction: new THREE.Vector3(0, 1, 0), reach: 2, head: .4 });
  const handles = [handle(0, 0, 0), handle(1, 0, 3), handle(2, 3, 0)];
  const on = headOnScreen(handles[0], camera, 900, 600);
  const middle = on.tip.clone().add(on.base).multiplyScalar(.5);
  assert.equal(handleAt([handles[0], handles[2]], middle.x, middle.y, camera, 900, 600)?.role, 0);
  assert.equal(handleAt([handles[0], handles[2]], middle.x + 40, middle.y, camera, 900, 600), null);
  const near = headOnScreen(handles[1], camera, 900, 600), nearMiddle = near.tip.clone().add(near.base).multiplyScalar(.5);
  assert.equal(handleAt(handles, nearMiddle.x, nearMiddle.y, camera, 900, 600)?.role, 1);
});

test('an arrow head behind the form cannot be taken: the labels between the viewer and the head hide it', () => {
  // A form's surface across the middle of a 20-cell box from -10 to 10: labels five cells thick (z from -2 to 3).
  const dims = [20, 20, 20], origin = [-10, -10, -10], grid = new Uint8Array(8000).fill(255);
  for (let z = 8; z < 13; z++) for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) grid[x + 20 * (y + 20 * z)] = 1;
  const eye = new THREE.Vector3(0, 0, 30);
  // In front of the surface: in sight. Behind it: hidden. Beside the box altogether: in sight.
  assert.equal(hiddenByLabels(grid, origin, 1, dims, eye, new THREE.Vector3(0, 0, 6), .5), false);
  assert.equal(hiddenByLabels(grid, origin, 1, dims, eye, new THREE.Vector3(0, 0, -6), .5), true);
  assert.equal(hiddenByLabels(grid, origin, 1, dims, new THREE.Vector3(15, 0, 30), new THREE.Vector3(15, 0, -6), .5), false);
  // A point at the surface itself: the last stretch before the point is not looked at.
  assert.equal(hiddenByLabels(grid, origin, 1, dims, eye, new THREE.Vector3(0, 0, .2), 0), true);
  assert.equal(hiddenByLabels(grid, origin, 1, dims, eye, new THREE.Vector3(0, 0, .2), 3), false);
  // A sight line that only passes through the labels' outer cells (close by the surface, not through it) hides nothing.
  assert.equal(hiddenByLabels(grid, origin, 1, dims, new THREE.Vector3(-30, 0, 2.5), new THREE.Vector3(30, 0, 2.5), .5), false);
  assert.equal(hiddenByLabels(grid, origin, 1, dims, new THREE.Vector3(-30, 0, .5), new THREE.Vector3(30, 0, .5), .5), true);
  // handleAt leaves a hidden head out, and takes the next one under the pointer.
  const camera = new THREE.PerspectiveCamera(40, 1, .1, 100);
  camera.position.set(0, 0, 20); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(); camera.updateProjectionMatrix();
  const handle = (z, role) => ({ role, piece: role, centre: new THREE.Vector3(0, 0, z), direction: new THREE.Vector3(0, 1, 0), reach: 2, head: .5 });
  const near = handle(3, 0), far = handle(-3, 1), on = headOnScreen(near, camera, 800, 800);
  const x = (on.tip.x + on.base.x) / 2, y = (on.tip.y + on.base.y) / 2;
  assert.equal(handleAt([near, far], x, y, camera, 800, 800)?.role, 0);
  assert.equal(handleAt([near, far], x, y, camera, 800, 800, h => h !== near, 40)?.role, 1);
  assert.equal(handleAt([near, far], x, y, camera, 800, 800, () => false, 40), null);
});

test('the directions across a pull are the screen\'s right and up when the view looks along it', () => {
  // Drawn off towards +X: the world's upright up the screen.
  const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-12);
  const side = acrossPull([1, 0, 0]);
  assert(near(side.right, [0, 0, -1]) && near(side.up, [0, 1, 0]), JSON.stringify(side));
  // Straight up or down: across is X and Z.
  assert.deepEqual(acrossPull([0, 1, 0]), { right: [1, 0, 0], up: [0, 0, 1] });
  assert.deepEqual(acrossPull([0, -1, 0]), { right: [1, 0, 0], up: [0, 0, 1] });
  // Any other: unit, square to the pull and to each other, as a camera looking back along the pull has them.
  const pull = new THREE.Vector3(.3, .5, -.81).normalize(), frame = acrossPull(pull.toArray());
  const camera = new THREE.PerspectiveCamera();
  camera.position.copy(pull); camera.up.set(0, 1, 0); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0), up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
  assert(right.distanceTo(new THREE.Vector3(...frame.right)) < 1e-9, `right ${frame.right}`);
  assert(up.distanceTo(new THREE.Vector3(...frame.up)) < 1e-9, `up ${frame.up}`);
});

test('painted strokes are read with the pins: kept in order, without those no piece answers for', () => {
  const stroke = (role, points = [1, 2, 3]) => ({ role, radius: .5, points });
  const pins = normalizePins({ parting: [0, 0, 1], pieces: [{ direction: [1, 0, 0], anchor: [0, 0, 0] }],
    paint: [stroke(-1), stroke(0), stroke(2), stroke(3), stroke(1, [1, 2]), { role: 1, radius: -1, points: [1, 2, 3] }, stroke(-1, [4, 5, 6]), stroke(1.5), 'x'] });
  // The leading rub-out, the piece no pin answers for, the broken ones: gone. The rest in order.
  assert.deepEqual(pins.paint, [stroke(0), stroke(2), stroke(-1, [4, 5, 6])]);
  // A block's stroke without a pinned parting says nothing; nor do strokes alone.
  assert.equal(normalizePins({ pieces: [{ direction: [1, 0, 0], anchor: [0, 0, 0] }], paint: [stroke(0), stroke(1)] }).paint, undefined);
  assert.equal(normalizePins({ paint: [stroke(0)] }), NO_PINS);
  // The key changes with the paint, and is the same for the same paint.
  const more = { ...pins, paint: [...pins.paint, stroke(2, [7, 8, 9])] };
  assert.notEqual(pinsKey(pins), pinsKey(more));
  assert.notEqual(pinsKey(pins), pinsKey({ ...pins, paint: undefined }));
  assert.equal(pinsKey(pins), pinsKey(normalizePins(JSON.parse(JSON.stringify(pins)))));
  // The key reads each stroke once: the same strokes in a new list, with one more, give the key that list gives afresh.
  const again = { ...pins, paint: [...pins.paint.map(s => ({ ...s, points: [...s.points] })), stroke(2, [7, 8, 9])] };
  assert.equal(pinsKey(more), pinsKey(again));
  assert.notEqual(pinsKey(more), pinsKey({ ...pins, paint: [stroke(2, [7, 8, 9]), ...pins.paint] }));
  // At the limits: the last 400 strokes are kept, and a stroke of more than 500 points is not read.
  const many = normalizePins({ parting: [0, 0, 1], pieces: [], paint: Array.from({ length: 401 }, (_, n) => stroke(0, [n, 0, 0])) });
  assert.equal(many.paint.length, 400);
  assert.deepEqual(many.paint[0].points, [1, 0, 0]);
  const long = n => stroke(0, new Array(n * 3).fill(1));
  assert.deepEqual(normalizePins({ parting: [0, 0, 1], pieces: [], paint: [long(500), long(501)] }).paint.map(s => s.points.length), [1500]);
});

test('locks are read with the pins; a pull removed takes its lock with it, gives its paint to another piece or takes it along, and moves the later ones down', () => {
  const pin = x => ({ direction: [1, 0, 0], anchor: [x, 0, 0] }), stroke = (role, x = 0) => ({ role, radius: 1, points: [x, 0, 0] });
  const pins = normalizePins({ parting: [0, 0, 1], pieces: [pin(1), pin(2), pin(3)], paint: [stroke(0), stroke(2), stroke(3), stroke(-1), stroke(4)], locked: [4, 2, 2, 7, 'x', 1.5, 0] });
  // Locks: whole numbers of parts the pins have, each once, in order.
  assert.deepEqual(pins.locked, [0, 2, 4]);
  assert.notEqual(pinsKey(pins), pinsKey({ ...pins, locked: [0, 2] }));
  assert.equal(normalizePins({ pieces: [pin(1)], locked: [0, 1] }).locked, undefined);
  // The middle pull removed, its paint given to the last: that one is role 3 now, and keeps its lock.
  const merged = withoutPieces(pins, [3], 4);
  assert.deepEqual(merged.pieces.map(p => p.anchor[0]), [1, 3]);
  assert.deepEqual(merged.paint.map(s => s.role), [0, 2, 3, -1, 3]);
  assert.deepEqual(merged.locked, [0, 2, 3]);
  // The first pull removed with its paint: its lock goes too.
  const dropped = withoutPieces(pins, [2]);
  assert.deepEqual(dropped.pieces.map(p => p.anchor[0]), [2, 3]);
  assert.deepEqual(dropped.paint.map(s => s.role), [0, 2, -1, 3]);
  assert.deepEqual(dropped.locked, [0, 3]);
  // Its paint given to a block.
  assert.deepEqual(withoutPieces(pins, [2], 1).paint.map(s => s.role), [0, 1, 2, -1, 3]);
  // Nothing to remove: the same pins.
  assert.equal(withoutPieces(pins, [0, 9]), pins);
  // Propose again keeps the locked: the block's parting and paint, the first and last pulls with theirs, and what was rubbed out between.
  const kept = lockedOnly(pins);
  assert.deepEqual(kept.parting, [0, 0, 1]);
  assert.deepEqual(kept.pieces.map(p => p.anchor[0]), [1, 3]);
  assert.deepEqual(kept.paint.map(s => s.role), [0, 2, -1, 3]);
  assert.deepEqual(kept.locked, [0, 2, 3]);
  // Only a further piece locked: the parting is forgotten, and a block's paint with it.
  const one = lockedOnly({ ...pins, locked: [3] });
  assert.equal(one.parting, undefined);
  assert.deepEqual(one.pieces.map(p => p.anchor[0]), [2]);
  assert.deepEqual(one.paint.map(s => s.role), [2, -1]);
  assert.deepEqual(one.locked, [2]);
  // Nothing locked: nothing kept.
  assert.equal(lockedOnly({ ...pins, locked: undefined }), NO_PINS);
});

test('a whole piece as paint: every cell of the piece at the surface is wholly within a stroke\'s reach, the paint goes about a cell past the border and no further; inset, it stops short and reaches nothing of the neighbour', () => {
  // A grid 24 x 20 x 9: piece 1 where x < 13, piece 2 beyond, and no labels in the top layer.
  const dims = [24, 20, 9], origin = [-3, 2, 5], cell = .5, grid = new Uint8Array(24 * 20 * 9);
  for (let z = 0; z < 9; z++) for (let y = 0; y < 20; y++) for (let x = 0; x < 24; x++) grid[x + 24 * (y + 20 * z)] = z === 8 ? 255 : (1 << 4) | (x < 13 ? 1 : 2) | (x === 12 || x === 13 ? 128 : 0);
  const labels = { grid, dims, origin, cell };
  const centre = (x, y, z) => [origin[0] + (x + .5) * cell, origin[1] + (y + .5) * cell, origin[2] + (z + .5) * cell];
  const points = strokes => strokes.flatMap(s => Array.from({ length: s.points.length / 3 }, (_, n) => [...s.points.slice(n * 3, n * 3 + 3), s.radius]));
  /** How far inside the nearest stroke's reach a place is (negative: out of reach). */
  const inside = (strokes, p) => Math.max(...points(strokes).map(q => q[3] - Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2])));
  const all = fillStrokes(labels, 1, 4, false);
  assert(all.length >= 1 && all.every(s => s.role === 4 && s.points.length % 3 === 0 && s.radius > 0));
  // (Cells at the surface: labels on every side. The whole cell: its centre is inside by 0.87 of a cell.)
  for (let z = 1; z < 7; z++) for (let y = 1; y < 19; y++) for (let x = 1; x < 13; x++) assert(inside(all, centre(x, y, z)) >= .87 * cell - 1e-9, `cell ${x},${y},${z}`);
  // Past the border: the neighbour's cells two and more in are out of reach.
  for (let y = 1; y < 19; y++) for (let x = 15; x < 23; x++) assert(inside(all, centre(x, y, 3)) < 0, `neighbour ${x},${y}`);
  // Away from the neighbour the cubes are large: far fewer points than cells.
  assert(points(all).length < 12 * 18 * 6 / 4, String(points(all).length));
  // Inset: nothing of the neighbour is reached at all, and the piece is still covered up to two cells from the border.
  const inner = fillStrokes(labels, 1, 4, true);
  assert(points(inner).length > 0 && points(inner).length < points(all).length);
  for (let y = 1; y < 19; y++) for (let x = 13; x < 23; x++) assert(inside(inner, centre(x, y, 3)) < 0, `neighbour ${x},${y}: ${inside(inner, centre(x, y, 3))}`);
  for (let y = 1; y < 19; y++) for (let x = 1; x < 10; x++) assert(inside(inner, centre(x, y, 3)) >= .87 * cell - 1e-9, `cell ${x},${y}`);
  // A piece with no labels: no strokes. A piece on its own, however large: few points, in strokes of 500 at most.
  assert.deepEqual(fillStrokes(labels, 5, 4, false), []);
  const big = { grid: new Uint8Array(60 * 60 * 60).fill((1 << 4) | 3), dims: [60, 60, 60], origin: [0, 0, 0], cell: 1 };
  const filled = fillStrokes(big, 3, 2, false);
  assert(points(filled).length <= 2000 && filled.every(s => s.points.length <= 1500) && filled.length <= 4, `${points(filled).length} points, ${filled.length} strokes`);
  assert(inside(filled, [1.5, 1.5, 1.5]) >= .87 && inside(filled, [58.5, 58.5, 58.5]) >= .87);
});

test('seams are read with the pins: lines of two points or more; pins of seams alone are pins; Propose again forgets them', () => {
  const line = (...xs) => ({ points: xs.flatMap(x => [x, 0, 0]) });
  const pins = normalizePins({ pieces: [], seams: [line(0, 1, 2), line(5), { points: [1, 2, 3, 4] }, { points: [0, 0, 0, 1, 0, NaN] }, 'x', line(3, 4)] });
  assert.deepEqual(pins.seams, [line(0, 1, 2), line(3, 4)]);
  assert.equal(hasPins(pins), true);
  assert.equal(normalizePins({ pieces: [], seams: [line(5)] }), NO_PINS);
  // The key of a check changes with the seams, and is the same for the same seams.
  assert.notEqual(pullsKey(pins), pullsKey({ ...pins, seams: [line(0, 1, 2)] }));
  assert.notEqual(pullsKey(pins), '');
  assert.equal(pullsKey(pins), pullsKey(normalizePins(JSON.parse(JSON.stringify(pins)))));
  // The most kept: the last sixty; a seam of more than 500 points is not read.
  assert.equal(normalizePins({ pieces: [], seams: Array.from({ length: 61 }, (_, n) => line(n, n + 1)) }).seams.length, 60);
  assert.equal(normalizePins({ pieces: [], seams: [{ points: new Array(1503).fill(1) }] }), NO_PINS);
  // A pull removed leaves the seams; Propose again forgets them, with or without locked pieces.
  const pin = x => ({ direction: [1, 0, 0], anchor: [x, 0, 0] });
  const both = normalizePins({ parting: [0, 0, 1], pieces: [pin(1), pin(2)], locked: [3], seams: [line(0, 1)] });
  assert.deepEqual(withoutPieces(both, [2]).seams, [line(0, 1)]);
  assert.equal(lockedOnly(both).seams, undefined);
  assert.deepEqual(lockedOnly(both).pieces, [pin(2)]);
  assert.equal(lockedOnly(pins), NO_PINS);
});

test('the distance between two stretches is the least there is; a path that crosses a seam anywhere along its line takes it away', () => {
  // Against trying many places along both, for stretches of every kind: crossing, apart, parallel, and either a single point.
  let seed = 3;
  const random = () => { seed = (Math.imul(seed, 1103515245) + 12345) | 0; return ((seed >>> 8) & 0xffff) / 0x10000 * 2 - 1; };
  for (let n = 0; n < 1500; n++) {
    const p = [random(), random(), random()], q = n % 7 === 0 ? [...p] : [random(), random(), random()], r = [random(), random(), random()];
    const t = n % 11 === 0 ? [...r] : n % 13 === 0 ? r.map((v, k) => v + (q[k] - p[k]) * .7) : [random(), random(), random()];
    let least = Infinity;
    for (let i = 0; i <= 40; i++) for (let j = 0; j <= 40; j++) least = Math.min(least, Math.hypot(...[0, 1, 2].map(k => p[k] + (q[k] - p[k]) * i / 40 - r[k] - (t[k] - r[k]) * j / 40)));
    const found = apart(p, q, r, t);
    assert(found <= least + 1e-9 && found >= least - .08, `${n}: ${found} against ${least}`);
  }
  assert.equal(apart([0, 1, 0], [0, -1, 0], [-2, 0, 0], [2, 0, 0]), 0);
  // A seam of two far points, and one of many: a swipe across the middle of the first takes it; a touch on the second's end takes that.
  const long = { points: [-5, 0, 0, 5, 0, 0] }, bent = { points: [0, 3, 0, 1, 3, 0, 1, 4, 0] };
  assert.deepEqual(seamsAway([long, bent], [0, 1, 0], [0, -1, 0], .1), [bent]);
  assert.deepEqual(seamsAway([long, bent], [1.05, 4.05, 0], [1.05, 4.05, 0], .1), [long]);
  assert.deepEqual(seamsAway([long, bent], [0, 1, 0], [0, .5, 0], .1), [long, bent]);
});

