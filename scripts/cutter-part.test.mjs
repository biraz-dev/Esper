import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// What of a bent cutter its solids can feel, as a surface to be bent (src/cutter-part.ts): a box, a prism, a cylinder or a
// cone with its sides drawn in, its triangles fine where a bend takes hold and large beside. What comes of it in a file is
// in cut-carried.test.mjs; here the surface itself is looked at, over shapes, boxes and bends made at random.
//
// (Wrong versions seen to fail here: a side that was drawn in made as finely as the rest; an end that a bend holds filled with
// few, or folded over itself where its middle does not see all of its outline; one that does not meet the places on its side;
// turned inward; a cone drawn in as a cylinder, or without allowing for how far its side leans; a round one of few sides; fine
// nowhere, or in one direction alone; more triangles than asked; only its ends drawn in; a ball or a bevel drawn in too.)

const { drawnIn, partSurface } = await load('cutter-part');
const { primitiveBounds, sampledContour } = await load('sdf-primitives');

const EVERYWHERE = new THREE.Box3(new THREE.Vector3().setScalar(-1e9), new THREE.Vector3().setScalar(1e9));
const prism = (corners, height = 3) => ['sdf-polygon', { height, contour: corners.map(([x, z, ...out]) => ({ position: [x, z], in: out.length ? out.map(value => -value) : [0, 0], out: out.length ? out : [0, 0] })) }];
const L = [[0, 0], [1, 0], [1, .3], [.3, .3], [.3, 1], [0, 1]], U = [[0, 0], [1, 0], [1, 1], [.7, 1], [.7, .3], [.3, .3], [.3, 1], [0, 1]];
const SHAPES = {
  box: ['sdf-cube', { width: 2, height: 2, depth: 2 }], slab: ['sdf-cube', { width: .3, height: 2, depth: 4 }],
  cylinder: ['sdf-cylinder', { bottomRadius: .6, topRadius: .6, height: 3 }], 'cone, wide above': ['sdf-cylinder', { bottomRadius: .3, topRadius: .9, height: 3 }], 'cone, wide below': ['sdf-cylinder', { bottomRadius: .9, topRadius: .3, height: 3 }],
  'cone with a point': ['sdf-cone', { bottomRadius: .8, topRadius: 0, height: 2 }], 'half a cylinder': ['sdf-cylinder', { bottomRadius: .7, topRadius: .7, height: 3, sweep: 180 }], 'most of a cylinder': ['sdf-cylinder', { bottomRadius: .7, topRadius: .7, height: 3, sweep: 300 }],
  // (Outlines run one way and the other; with corners that lie in the line of their neighbours, which a filled end passes by.)
  'prism of five': prism(Array.from({ length: 5 }, (_, i) => [Math.cos(i * 1.2566), Math.sin(i * 1.2566)])), 'prism of five, turned': prism(Array.from({ length: 5 }, (_, i) => [Math.cos(-i * 1.2566), Math.sin(-i * 1.2566)])),
  L: prism(L), 'L, turned': prism([...L].reverse()), U: prism(U), 'corners in line': prism([[0, 0], [.5, 0], [1, 0], [1, 1], [.2, 1], [0, 1], [0, .5]]),
  'a curved outline': prism([[.8, 0, 0, .5], [0, .8, -.5, 0], [-.8, 0, 0, -.5], [0, -.8, .5, 0]]),
};
/** A surface's triangles; how many of its edges are not run once each way; what it encloses; the least of twice their areas. */
function told({ points, index }) {
  const runs = new Map(), triangles = []; let volume = 0, least = Infinity, open = 0;
  for (let t = 0; t < index.length; t += 3) {
    const corners = [0, 1, 2].map(k => new THREE.Vector3().fromArray(points, index[t + k] * 3)), [a, b, c] = corners; triangles.push(new THREE.Triangle(a, b, c));
    volume += a.dot(b.clone().cross(c)) / 6; least = Math.min(least, b.clone().sub(a).cross(c.clone().sub(a)).length());
    for (let k = 0; k < 3; k++) { const key = index[t + k] * 2 ** 26 + index[t + (k + 1) % 3]; runs.set(key, (runs.get(key) ?? 0) + 1); }
  }
  for (const [key, count] of runs) if (count !== 1 || runs.get(key % 2 ** 26 * 2 ** 26 + Math.floor(key / 2 ** 26)) !== 1) open++;
  return { triangles, open, volume, least };
}
const longestOf = ({ a, b, c }) => Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a));
/** What a shape holds whose sides are drawn in to `box`, and by how much less the flat sides of a round one may hold: they
 * stand off it by a hundredth of `edge` at most. */
function enclosed([kind, sdf], box, edge) {
  const { x, y, z } = box.getSize(new THREE.Vector3()); if (kind === 'sdf-cube') return [x * y * z, 0];
  if (kind === 'sdf-polygon') { const outline = sampledContour(sdf.contour); return [y * Math.abs(outline.reduce((sum, [px, pz], i) => { const [nx, nz] = outline[(i + 1) % outline.length]; return sum + px * nz - nx * pz; }, 0)) / 2, 0]; }
  const radius = height => sdf.bottomRadius + (sdf.topRadius - sdf.bottomRadius) * (height / sdf.height + .5), [low, high] = [radius(box.min.y), radius(box.max.y)], turn = Math.PI * (sdf.sweep ?? 360) / 360;
  return [turn * y * (low * low + low * high + high * high) / 3, turn * y * (low + high) * edge / 100];
}

test('a cutter\'s part is the cutter there: closed, turned outward, as large, fine where a bend takes hold and large beside', () => {
  let state = 20261231; const random = () => (state = state * 48271 % 2147483647) / 2147483647, among = (a, b) => a + (b - a) * random();
  const counts = { parts: 0, none: 0, held: 0, taken: 0, large: 0 }, names = Object.keys(SHAPES);
  for (let scene = 0; scene < 900; scene++) {
    const name = names[scene % names.length], shape = SHAPES[name], [kind, sdf] = shape, whole = primitiveBounds(kind, sdf), size = whole.getSize(new THREE.Vector3()), at = `scene ${scene}, ${name}`;
    // What is felt: from somewhere within to somewhere within, or past the end, on each axis.
    const felt = new THREE.Box3(); for (const axis of ['x', 'y', 'z']) { const [from, to] = [random() < .3 ? -.1 : among(0, .9), random() < .3 ? 1.1 : among(.1, 1)].sort((a, b) => a - b); felt.min[axis] = whole.min[axis] + size[axis] * from; felt.max[axis] = whole.min[axis] + size[axis] * Math.max(from + .05, to); }
    const box = drawnIn(kind, sdf, felt);
    if (!box) { assert(felt.containsBox(whole) || kind !== 'sdf-cube' && felt.min.y <= whole.min.y && felt.max.y >= whole.max.y, `${at}: none only where nothing of it lies beyond`); counts.none++; continue; }
    for (const axis of ['x', 'y', 'z']) {
      const sides = kind === 'sdf-cube' || axis === 'y' ? [Math.max(whole.min[axis], felt.min[axis]), Math.min(whole.max[axis], felt.max[axis])] : [whole.min[axis], whole.max[axis]];
      assert.deepEqual([box.min[axis], box.max[axis]], sides, `${at}: drawn in to what is felt`);
    }
    const bends = Array.from({ length: Math.floor(random() * 4) }, () => { const middle = new THREE.Vector3(...['x', 'y', 'z'].map(axis => whole.min[axis] + size[axis] * among(-.1, 1.1))); return new THREE.Box3().setFromCenterAndSize(middle, new THREE.Vector3().setScalar(among(.1, 1))); });
    if (random() < .15) bends.push(EVERYWHERE);
    const longest = among(.03, .12), made = partSurface(kind, sdf, box, bends, longest, Infinity), held = bends.some(bend => box.min.y === whole.min.y && bend.min.y <= box.min.y && bend.intersectsBox(box) || box.max.y === whole.max.y && bend.max.y >= box.max.y && bend.intersectsBox(box));
    if (held) counts.held++;
    if (!made) { assert(held && ['L', 'L, turned', 'U'].includes(name), `${at}: none only where an end of its own is held, and its middle does not see its outline`); counts.none++; continue; }
    const { triangles, open, volume, least } = told(made); counts.parts++;
    assert.equal(open, 0, `${at}: closed`); assert(least > 0, `${at}: every triangle has an area`);
    const [full, less] = enclosed(shape, box, longest); assert(volume < full * (1 + 1e-5) && volume > full * (1 - 1e-5) - less, `${at}: as large as the cutter is there, and turned outward: ${volume} for ${full}`);
    assert(box.clone().expandByScalar(1e-6).containsBox(new THREE.Box3().setFromArray(made.points)), `${at}: within its box`);
    // (An end filled from a middle that does not see all of its outline would lie folded over itself, and hold as much.)
    for (const end of ['min', 'max']) {
      const areas = triangles.filter(({ a, b, c }) => [a, b, c].every(corner => corner.y === Math.fround(box[end].y))).map(({ a, b, c }) => (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x));
      const sum = Math.abs(areas.reduce((all, area) => all + area, 0)), all = areas.reduce((all, area) => all + Math.abs(area), 0); assert(all <= sum * (1 + 1e-5), `${at}: an end folded over itself, ${all} for ${sum}`);
    }
    // A side that was drawn in lies where no solid is: whatever bends it, few will do.
    const drawn = ({ a, b, c }) => ['x', 'y', 'z'].some(axis => ['min', 'max'].some(end => box[end][axis] !== whole[end][axis] && [a, b, c].every(corner => Math.abs(corner[axis] - box[end][axis]) < 1e-6)));
    // (A cell's two sides are as long as asked at most, and its diagonal longer: on an end, ring by ring, they lean.)
    const near = bends.map(bend => bend.clone().expandByScalar(-1e-5)), allowed = longest * (held ? 2 : 1.45);
    for (const triangle of triangles) {
      const taken = near.some(bend => bend.intersectsTriangle(triangle)); if (taken) counts.taken++;
      if (longestOf(triangle) <= allowed) continue;
      counts.large++; assert(!taken || drawn(triangle), `${at}: one ${longestOf(triangle) / longest} times as long as asked where a bend takes hold`);
    }
    // And for few triangles, longer ones: as many as it may have, and not half as many.
    const most = Math.ceil(triangles.length * among(.3, .9)), fewer = partSurface(kind, sdf, box, bends, longest, most), count = fewer && fewer.index.length / 3;
    if (triangles.length > 1500) assert(count <= most && count > most / 4, `${at}: ${count} triangles where ${most} are allowed`);
  }
  assert(counts.parts > 500 && counts.held > 100 && counts.taken > 1e5 && counts.large > 1e4, `enough of each was looked at: ${JSON.stringify(counts)}`);
});

test('where no bend takes hold, it is made of as few triangles as fill it, and a bend that holds a little makes few more', () => {
  const felt = new THREE.Box3(new THREE.Vector3(-.8, -.8, -.8), new THREE.Vector3(.8, .8, .8)), count = (name, bends, longest = .02) => { const [kind, sdf] = SHAPES[name]; return partSurface(kind, sdf, drawnIn(kind, sdf, felt), bends, longest, Infinity).index.length / 3; };
  assert.deepEqual([count('box', []), count('prism of five', []), count('L', []), count('U', [])], [12, 2 * 5 + 2 * 3, 2 * 6 + 2 * 4, 2 * 8 + 2 * 6]);
  // (The sides of a round one stand for it: a hundredth of an edge off it at most.)
  const [, { bottomRadius }] = SHAPES.cylinder, sides = (count('cylinder', []) + 4) / 4; assert(bottomRadius * (1 - Math.cos(Math.PI / sides)) < .02 / 100 && sides < 200, `${sides} sides`);
  // A slab's own two faces, 1.6 by 1.6, held by a small ball in their middle, and by what moves everything: in squares of .02, two each.
  const ball = new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3().setScalar(.4)), held = count('slab', [ball]), all = count('slab', [EVERYWHERE]), squares = across => 2 * 2 * across * across;
  assert(held >= squares(20) && held < squares(24), `${held} triangles for .4 by .4 in two faces`); assert(all >= squares(80) && all < squares(82), `${all} for the whole of them: the sides that were drawn in take hardly any`);
});

test('an end is filled to every corner of its outline, however many of them lie in one line', () => {
  // (A slanting side clicked in several goes, with Shift held, and a corner in the midst of it made a curve or two: its places lie in
  // one line but for their last digits. Export STL stopped at one such cut in fifteen. Wrong versions seen to fail here: each triangle
  // turned by its own area, which says nothing where there is hardly any; corners left out that lie in line; none moved by a hair.)
  let state = 31122026; const random = () => (state = state * 48271 % 2147483647) / 2147483647, among = (a, b) => a + (b - a) * random(), whole = most => Math.floor(random() * most); let curves = 0;
  for (let scene = 0; scene < 400; scene++) {
    const goes = 2 + whole(4), way = random() < .5 ? [1, 1] : [among(.2, 1), among(.2, 1)], line = [0]; while (line.length <= goes) line.push(line.at(-1) + among(.1, .4)); const [far] = line.slice(-1);
    const places = [...line.map(at => way.map(along => at * along - .5)), [far * way[0] - .5 + among(.3, 1), far * way[1] - .5], [among(.1, .6), -.5 - among(0, .3)]], none = [0, 0];
    const contour = places.map((position, i) => { const curve = i && i < goes && random() < .5; if (curve) curves++; return { position, in: curve ? position.map((v, axis) => (places[i - 1][axis] - v) / 3) : none, out: curve ? position.map((v, axis) => (places[i + 1][axis] - v) / 3) : none }; });
    const shape = ['sdf-polygon', { height: 3, contour: random() < .5 ? contour : contour.map(({ position, in: before, out }) => ({ position, in: out, out: before })).reverse() }], box = drawnIn(...shape, new THREE.Box3(new THREE.Vector3(-9, -.5, -9), new THREE.Vector3(9, .5, 9)));
    const made = partSurface(...shape, box, [new THREE.Box3(new THREE.Vector3(-.2, -.2, -.2), new THREE.Vector3(.2, .2, .2))], .05, Infinity); assert(made, `scene ${scene}: made`);
    const { open, volume } = told(made), [full] = enclosed(shape, box, .05); assert.equal(open, 0, `scene ${scene}: closed`); assert(Math.abs(volume / full - 1) < 1e-5, `scene ${scene}: ${volume} for ${full}`);
  }
  assert(curves > 200, `${curves} curves`);
});

test('a cutter that only touches what its solids can feel, or reaches a hair into it, still has a part that is a solid', () => {
  // (Of no height it is none, and Export STL stopped. Wrong versions seen to fail here: no least height; one that leaves the cutter.)
  let judged = 0;
  for (const [name, shape] of Object.entries(SHAPES)) for (const hair of [0, 1e-12, 1e-7, 1e-4]) for (const axis of shape[0] === 'sdf-cube' ? ['x', 'y', 'z'] : ['y']) for (const end of ['min', 'max']) {
    const whole = primitiveBounds(...shape), felt = whole.clone().expandByScalar(1), at = `${name}, ${hair} into its ${axis} ${end}`; if (end === 'min') felt.max[axis] = whole.min[axis] + hair; else felt.min[axis] = whole.max[axis] - hair;
    const box = drawnIn(...shape, felt); assert(whole.containsBox(box), `${at}: within the cutter`); assert(box.containsBox(whole.clone().intersect(felt)), `${at}: all that is felt`);
    const size = box.getSize(new THREE.Vector3()), made = partSurface(...shape, box, [EVERYWHERE], .1, Infinity) ?? partSurface(...shape, box, [], .1, Infinity), { open, volume } = told(made), [full, less] = enclosed(shape, box, .1);
    assert(size[axis] > 9e-4 * Math.max(...size.toArray()) && size[axis] < .01, `${at}: ${size[axis]} thick`); assert.equal(open, 0, `${at}: closed`); assert(volume < full * (1 + 1e-4) && volume > full * (1 - 1e-4) - less, `${at}: ${volume} for ${full}`); judged++;
  }
  assert(judged > 100, `${judged} judged`);
});

test('a wide flat one that a bend holds all over is counted before it is made, not after', () => {
  // (Its two faces are laid ring by ring from their middle. With only its sides counted, each was made in millions of triangles and
  // thrown away, try by try: 5 s for these six here, and over a gigabyte of memory. Counted, they take 0.1 s.)
  const began = performance.now(); let made = 0;
  for (const [kind, sdf] of [['sdf-cube', { width: 2, height: .01, depth: 2 }], ['sdf-cylinder', { bottomRadius: 1, topRadius: 1, height: .01 }]]) for (const longest of [.002, .0015, .001]) {
    const count = partSurface(kind, sdf, primitiveBounds(kind, sdf), [EVERYWHERE], longest, 30000).index.length / 3; assert(count > 15000 && count <= 30000, `${kind}: ${count} triangles`); made++;
  }
  assert.equal(made, 6); assert(performance.now() - began < 1500, `${Math.round(performance.now() - began)} ms`);
});

test('a shape without flat ends, or with its edges rounded, has no part: it is made as any bent shape is', () => {
  const felt = new THREE.Box3(new THREE.Vector3(-.2, -.2, -.2), new THREE.Vector3(.2, .2, .2));
  for (const [kind, sdf] of [['sdf-sphere', { radius: 1 }], ['sdf-sphere', { radius: 1, axes: [1, 2, 3] }], ['sdf-torus', { majorRadius: 1, tubeRadius: .3 }], ['sdf-cube', { width: 2, height: 2, depth: 2, bevel: .1 }], ['sdf-cylinder', { bottomRadius: 1, topRadius: 1, height: 2, bevel: .1 }]])
    assert.equal(drawnIn(kind, sdf, felt), undefined, kind);
  for (const name of ['box', 'cylinder', 'L']) assert(drawnIn(...SHAPES[name], felt), name);
  // Nor one that lies wholly elsewhere, or is felt all over.
  const [kind, sdf] = SHAPES.box; assert.equal(drawnIn(kind, sdf, felt.clone().translate(new THREE.Vector3(5, 0, 0))), undefined); assert.equal(drawnIn(kind, sdf, EVERYWHERE), undefined); assert.equal(drawnIn(...SHAPES.cylinder, felt.clone().translate(new THREE.Vector3(0, 9, 0))), undefined);
});
