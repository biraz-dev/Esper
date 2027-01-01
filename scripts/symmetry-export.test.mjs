// What leaves Esper of a form under a Symmetry is one closed body, made through the page's own export: beside the plane,
// across it, flush with it, lying along it and only touching it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sphere, group, wasm } from './slice-kit.mjs';
import { THREE, exportedSTL, stlTriangles, openEdges, volumeOf, enlarged, printReady } from './slice-export-kit.mjs';
import { bakery, formAt } from './bake-kit.mjs';
import { load } from './load-typescript.mjs';
const { symmetryGeometry } = await load('modifier-math');
const { createModifiers } = await load('modifiers');
const { stlSurfaces, writeSTL } = await load('stl');
const { meshSDFAsync } = await load('sdf');
const { executeSDFJob } = await load('sdf-job-executor');
const { createLocatorGeometry } = await load('locator');
const { normalizeField } = await load('field');
const { normalizeRadial } = await load('radial');

const turned = (axis, angle) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(...axis), angle), UPRIGHT = [0, 0, 1], ACROSS = [1, 0, 0];
const KINDS = { ball: ['sdf-sphere', { radius: 1 }], cube: ['sdf-cube', { width: 2, height: 2, depth: 2 }], cylinder: ['sdf-cylinder', { bottomRadius: 1, topRadius: 1, height: 2 }], ring: ['sdf-torus', { majorRadius: .8, tubeRadius: .3 }] };
function shape(kind, at, turn, sdf = {}, parent = null) {
  const mesh = sphere(0, kind); mesh.userData.kind = KINDS[kind][0]; mesh.userData.sdf = { blend: 0, operation: 'union', ...KINDS[kind][1], ...sdf };
  mesh.position.set(...at); if (turn) mesh.quaternion.copy(turn); mesh.userData.parentId = parent?.uuid ?? null; mesh.updateMatrixWorld(); return mesh;
}
function symmetry() {
  const above = new THREE.Mesh(createLocatorGeometry(), new THREE.MeshMatcapMaterial()); above.name = 'Symmetry';
  above.userData = { kind: 'symmetry', shading: 'white', parentId: null, symmetrySize: 1 }; return above;
}
/** A linked copy of `source` (a shape, a group or another copy), `size` times as large. */
function linked(source, at, { turn = null, size = 1, parent = null, name = 'Copy' } = {}) {
  const copy = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshMatcapMaterial()); copy.name = name; copy.userData = { kind: 'instance', shading: 'white', parentId: parent?.uuid ?? null, instanceSourceId: source.uuid };
  copy.position.set(...at); if (turn) copy.quaternion.copy(turn); copy.scale.setScalar(size); copy.updateMatrixWorld(true); return copy;
}
/** The file of `shapes` under a Symmetry, all of it moved by `moved`, the Symmetry itself `size` times as large (or so much each way). */
async function mirrored(shapes, { moved = null, size = 1 } = {}) {
  const above = symmetry(); for (const mesh of shapes) mesh.userData.parentId ??= above.uuid;
  above.scale.set(...(Array.isArray(size) ? size : [size, size, size])); above.updateMatrixWorld(true);
  const objects = [above, ...shapes]; if (moved) for (const object of objects) { object.applyMatrix4(moved); object.updateMatrixWorld(true); }
  enlarged(objects, 25);
  return { triangles: stlTriangles((await exportedSTL(objects)).stl), above, shapes };
}
/** How far, at most, a corner of a file lies from a ball or its image: their middles, and how large they are. */
const strays = (triangles, middles, radius) => { let most = 0; for (let k = 0; k < triangles.length; k += 3) most = Math.max(most, Math.min(...middles.map(([x, y, z]) => Math.abs(Math.hypot(triangles[k] - x, triangles[k + 1] - y, triangles[k + 2] - z) - radius)))); return most; };
const MM3 = 25 ** 3, near = (found, meant, within, said) => assert(Math.abs(found / meant - 1) < within, `${said}: ${(found / 1000).toFixed(3)} cm3, meant ${(meant / 1000).toFixed(3)}`);
// How much of a ball of radius 1 lies beyond the plane, its middle `at` from it.
const beyond = at => Math.PI * (2 / 3 + at - at ** 3 / 3);

// (Wrong versions seen to fail here: today's of 31 December, which left out the thinnest triangles, so that every one of
// these had open edges; a cut in the plane itself, which leaves half of a flush face standing as a wall; a face in the
// plane kept; an edge's cut point worked out from whichever end its triangle came to first.)
const BALL = 4 / 3 * Math.PI, HALF_TURN = Math.PI / 4;
for (const [said, make, volume] of [
  ['a ball beside the plane', () => [shape('ball', [2.2, .1, 0])], 2 * BALL],
  ['a ball across it', () => [shape('ball', [.3, 0, .2])], 2 * beyond(.3)],
  ['a ring, turned, beside it', () => [shape('ring', [2.1, 0, .3], turned([.6, 0, .8], .7))], 2 * 2 * Math.PI ** 2 * .8 * .09],
  ['a cube flush with it', () => [shape('cube', [1, 0, 0])], 16],
  ['a cylinder standing on it, turned about', () => [shape('cylinder', [1, 0, 0], turned(ACROSS, .7).multiply(turned(UPRIGHT, Math.PI / 2)))], 4 * Math.PI],
  ['a cylinder lying along it', () => [shape('cylinder', [1, .2, 0])], 4 * Math.PI],
  ['a cube on its edge along it', () => [shape('cube', [Math.SQRT2, 0, 0], turned(UPRIGHT, HALF_TURN))], 16],
  ['a ball that only touches it', () => [shape('ball', [1, 0, 0])], 2 * BALL],
]) test(`a form under a Symmetry is exported as one closed body, print ready: ${said}`, async () => {
  const { triangles } = await mirrored(make());
  assert.equal(openEdges(triangles), 0, 'open edges'); near(volumeOf(triangles), volume * MM3, .004, 'its volume');
  const ready = printReady(triangles); assert(ready.passes, ready.said);
});

// (Its surface comes by another way, the mesher's for what is bent. Wrong versions seen to fail: that way's step not told,
// which leaves the cube's flush face standing as a wall between the two halves.)
test('a form with a horn pulled out of it, across the plane or flush with it, is exported as one closed body', async () => {
  for (const [kind, at, volume] of [['ball', .3, 2 * beyond(.3)], ['cube', 1, 16]]) {
    const pulled = shape(kind, [at, 0, .2]), pull = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial()); pull.name = 'Field 1';
    pull.position.set(at, 1, .2); pull.updateMatrixWorld();
    const above = symmetry(); pull.userData = { kind: 'field', shading: 'white', parentId: above.uuid, fieldTargets: [pulled.uuid], field: normalizeField({ radius: .8, strength: 1, translation: [0, .9, 0], rotation: [0, 0, 0], scale: [1, 1, 1], flow: true }) };
    pulled.userData.parentId = above.uuid; const triangles = stlTriangles((await exportedSTL(enlarged([above, pulled, pull], 25))).stl), ready = printReady(triangles);
    assert.equal(openEdges(triangles), 0, kind); assert(volumeOf(triangles) > 1.02 * volume * MM3, `the ${kind} with its horn`); assert(ready.passes, `${kind}: ${ready.said}`);
  }
});

// (A copy is rounded once more, in its shape's own numbers, which are larger than the file's where the shape stands far from
// the plane or the Symmetry far from the middle. The first three are those of 90 such pairs that came out open, by 12, 4 and
// 152 edges, with the wrong versions: a weld as fine as the file's own rounding, or a copy not told to the writer; and the
// second of them with one rounding allowed for a copy where there are three.)
test('two shapes that blend are one body still where they are mirrored, near and far off, and turned', async () => {
  for (const [from, apart] of [[2.2, 1.55], [4.2, 1.7], [8, 1.1]]) {
    const { triangles } = await mirrored([shape('ball', [from, 0, 0], null, { blend: .2 }), shape('ball', [from + apart, .6, .3], turned([.36, .48, .8], .9), { blend: .2 })]);
    assert.equal(openEdges(triangles), 0, `balls ${apart} apart, ${from} from the plane`);
  }
  // Across the plane, a large one and a small one: both are cut at the same distance from it, or the join opens where it
  // runs into the plane. (Wrong version seen to fail: that distance taken from each shape's own size.)
  const across = await mirrored([shape('ball', [.3, 0, .2], null, { blend: .2 }), shape('ball', [.1, 1.05, .3], null, { blend: .2, radius: .3 })]);
  assert.equal(openEdges(across.triangles), 0, 'a large and a small one across the plane');
  const far = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(.5, -.7, .3)).setPosition(3, -2, 4); let judged = 0;
  for (const apart of [1.1, 1.4, 1.7]) {
    const { triangles } = await mirrored([shape('ball', [4.2, 0, 0], null, { blend: .2 }), shape('cube', [4.2 + apart, .6, .3], turned([.36, .48, .8], .9), { blend: .2 })], { moved: far });
    assert.equal(openEdges(triangles), 0, `${apart} apart`); assert(volumeOf(triangles) > 2 * 9 * MM3); judged++;
  }
  assert.equal(judged, 3);
});

// (Each shape's copies are cut at the plane by themselves, so their seam is cut twice. Where it runs into the plane at a low
// slope the two places lie further apart than a rounding: in each of these five planes, of 800 that were tried about there,
// it came out open without the writer's join of what the weld leaves open, join_open in rust/src/stl.rs.)
test('nor does it come apart where their seam only touches the plane', async () => {
  const above = symmetry(), balls = [shape('ball', [0, 0, 0], null, { blend: .2 }, above), shape('ball', [.1, 1.3, .2], null, { blend: .2, radius: .8 }, above)], objects = enlarged([above, ...balls], 25);
  const surfaces = await meshSDFAsync(balls, { resolution: 1, decimation: 0 }, undefined, { async run(job) { return executeSDFJob(wasm, job); } }, false, 'export', 'export', objects), evaluator = createModifiers(objects, () => {}, mesh => surfaces.get(mesh));
  for (const x of [-13.7246, -13.724, -13.7234, -13.7228, -13.7076]) {
    above.position.x = x; above.updateMatrixWorld(true); evaluator.update();
    const triangles = stlTriangles(writeSTL(stlSurfaces(balls, 4096), 4096)); assert(triangles.length > 9 * 20000); assert.equal(openEdges(triangles), 0, `the plane at ${x} mm`);
  }
});

// (The copies that a Radial sets out are rounded once more too. The first came out with 50 open edges, the others with 24
// each; wrong version seen to fail here: only a mirrored copy told to the writer.)
test('a form that a Radial sets round is one closed body at each place', async () => {
  for (const [apart, ready] of [[1.1, true], [1.4, true], [1.7, false]]) {
    const above = symmetry(); above.name = 'Radial'; above.userData = { kind: 'radial', shading: 'white', parentId: null, radial: normalizeRadial({ count: 5, radius: 0 }) };
    const pair = () => [shape('ball', [8, 0, 0], null, { blend: .2 }), shape('ball', [8.3, apart, .2], turned([.36, .48, .8], .9), { blend: .2 })], shapes = pair(); for (const mesh of shapes) mesh.userData.parentId = above.uuid;
    const triangles = stlTriangles((await exportedSTL(enlarged([above, ...shapes], 25), [], { resolution: 1 })).stl), one = stlTriangles((await exportedSTL(enlarged(pair(), 25), [], { resolution: 1 })).stl);
    assert.equal(openEdges(triangles), 0, `${apart} apart`); near(volumeOf(triangles), 5 * volumeOf(one), .0001, `${apart} apart, five of them`);
    if (ready) { const said = printReady(triangles); assert(said.passes, said.said); }
  }
});

// (Bake SDF and the Hollower's take what Export STL writes. Until 31 December they refused every form under a Symmetry: "the
// form's surface is not closed".)
test('Bake SDF takes a form under a Symmetry, both sides of it, solid and hollow', async () => {
  const points = new Float32Array(30000).map((_, i) => (((i + 1) * [.8191725134, .6710436067, .5497004779][i % 3]) % 1 - .5) * [140, 70, 70][i % 3]);
  const ball = x => (px, py, pz) => Math.hypot(px - x, py, pz) - 25, box = (px, py, pz) => { const d = [Math.abs(px) - 50, Math.abs(py) - 25, Math.abs(pz) - 25]; return Math.hypot(...d.map(v => Math.max(v, 0))) + Math.min(0, Math.max(...d)); };
  for (const [said, make, off] of [
    ['a ball across the plane', () => shape('ball', [.3, 0, 0]), (...p) => Math.min(ball(7.5)(...p), ball(-7.5)(...p))],
    ['a ball beside it', () => shape('ball', [1.4, 0, 0]), (...p) => Math.min(ball(35)(...p), ball(-35)(...p))],
    ['a cube flush with it', () => shape('cube', [1, 0, 0]), box],
  ]) for (const wall of [undefined, 4]) {
    const above = symmetry(), mesh = make(), what = `${said}${wall ? ', hollow' : ''}`; mesh.userData.parentId = above.uuid;
    const objects = enlarged([above, mesh], 25), page = bakery(objects); assert.equal(page.refusal([mesh]), null, what);
    const done = await page.bake([mesh], wall ? { wall } : {}); assert.equal(done.mesh.userData.parentId ?? null, null, `${what}: it stands by itself, and is not mirrored again`);
    const values = formAt(objects, points); let told = 0, wrong = 0;
    for (let k = 0; k < values.length; k++) {
      const d = off(...points.subarray(k * 3, k * 3 + 3)), clay = wall ? Math.max(d, -wall - d) : d; if (Math.abs(clay) < 1.2) continue;
      if (clay < 0) told++; if (clay < 0 !== values[k] < 0) wrong++;
    }
    assert.ok(told > 200, `${what}: ${told} samples lie in it`); assert.equal(wrong, 0, `${what}: ${wrong} samples are not as the form is`);
  }
});

// (Wrong versions seen to fail: the cut's distance taken in the Symmetry's own units, or in the scene's where it is asked
// in the Symmetry's, or along another axis of a Symmetry that is sized unevenly, or by its longest; a linked copy's surface
// judged by the steps of what it copies, or a copy of a copy by those of the last one alone; a copied group's by the steps
// that its shapes' own surfaces have.)
test('how finely it is cut at the plane goes by the form, however large the Symmetry is and however small a copy', async () => {
  const half = 2 * beyond(.3) * MM3, TILTED = new THREE.Matrix4().makeRotationFromQuaternion(turned([.36, .48, .8], .9));
  const counts = new Map();
  for (const [size, moved] of [[1], [40], [.02], [1, TILTED], [[40, 1, 1], TILTED], [[.02, 1, 5], TILTED], [[1, 40, 1], TILTED]]) {
    const { triangles } = await mirrored([shape('ball', [.3, 0, .2])], { size, moved }), middles = [[7.5, 0, 5], [-7.5, 0, 5]].map(at => new THREE.Vector3(...at).applyMatrix4(moved ?? new THREE.Matrix4()).toArray()), off = strays(triangles, middles, 25);
    const said = `a Symmetry ${[size].flat().join(' by ')} times as large${moved ? ', turned' : ''}`;
    assert.equal(openEdges(triangles), 0, said); near(volumeOf(triangles), half, .004, said); assert(off < .05, `${said}: ${off} mm off the ball`);
    // (And it is cut alike, triangle for triangle.)
    if (size === 1) counts.set(moved, triangles.length); else assert.equal(triangles.length, counts.get(moved), said);
  }
  // A linked copy a hundredth as large as the ball it copies, across the plane; and a copy of such a copy, no larger.
  for (const chain of [false, true]) {
    const above = symmetry(), source = shape('ball', [0, 0, 60]), between = linked(source, [0, 60, 0], { size: .01, name: 'Between' }), copy = linked(chain ? between : source, [.003, 0, 0], { size: .01, parent: above });
    const triangles = stlTriangles((await exportedSTL(enlarged([above, source, between, copy], 25), [copy])).stl), said = chain ? 'a copy of a small copy' : 'a small copy';
    assert.equal(openEdges(triangles), 0, said); near(volumeOf(triangles), half * 1e-6, .004, said);
    const off = strays(triangles, [[.075, 0, 0], [-.075, 0, 0]], .25); assert(off < .0005, `${said}: ${off} mm off the ball`);
  }
  // And one of a group of two, which stands across the plane; or flush with it; or one of a group that holds such a small copy.
  const over = symmetry(), pair = [shape('ball', [0, 0, 60], null, { blend: .2 }), shape('cube', [1.1, .4, 60.3], turned([.36, .48, .8], .9), { blend: .2 })], both = group('Pair', pair);
  both.position.set(0, 0, 60); both.updateMatrixWorld(true); const twin = linked(both, [.4, 0, 0], { parent: over, name: 'Twin' }), group2 = stlTriangles((await exportedSTL(enlarged([over, both, ...pair, twin], 25), [twin])).stl);
  assert.equal(openEdges(group2), 0, 'a copied group'); assert(volumeOf(group2) > 8 * MM3, 'a copied group');
  const beside = symmetry(), parts = [shape('cube', [1, 0, 60], null, { blend: .2 }), shape('ball', [2.2, .7, 60.3], null, { blend: .2 })], held = group('Held', parts);
  held.position.set(0, 0, 60); held.updateMatrixWorld(true); const image = linked(held, [0, 0, 0], { parent: beside, name: 'Image' }), flush = stlTriangles((await exportedSTL(enlarged([beside, held, ...parts, image], 25), [image])).stl), ready = printReady(flush);
  assert.equal(openEdges(flush), 0, 'a copied group, flush'); assert(volumeOf(flush) > 16 * MM3, 'a copied group, flush'); assert(ready.passes, `a copied group, flush: ${ready.said}`);
  const last = symmetry(), large = shape('ball', [0, 0, 60]), small = linked(large, [0, 60, 0], { size: .01 }), set = group('Set', [small]);
  set.position.set(0, 60, 0); set.updateMatrixWorld(true); const again = linked(set, [.003, 0, 0], { parent: last, name: 'Again' }), tiny = stlTriangles((await exportedSTL(enlarged([last, large, set, small, again], 25), [again])).stl);
  assert.equal(openEdges(tiny), 0, 'a copied group of a small copy'); near(volumeOf(tiny), half * 1e-6, .004, 'a copied group of a small copy');
});

// (Each of its corners is rounded once more, in the group's own numbers. They came out with 136, 40 and 12 open edges, as on
// the page of 31 December; wrong version seen to fail: such a copy not told to the writer.)
test('a linked copy of a group is one closed body where the group is: of a Symmetry, of a Radial, of two balls far from its middle', async () => {
  const TURN = turned([.36, .48, .8], .9), pair = (from, apart, parent) => [shape('ball', [from, 0, 0], null, { blend: .2 }, parent), shape('ball', [from + apart[0], apart[1], apart[2]], TURN, { blend: .2 }, parent)]; let judged = 0;
  for (const [said, holder, from, apart, at, turn, times] of [
    ['a Symmetry', symmetry(), 8, [1.1, .6, .3], [0, 0, 0], TURN, 2],
    ['a Radial', Object.assign(symmetry(), { name: 'Radial', userData: { kind: 'radial', shading: 'white', parentId: null, radial: normalizeRadial({ count: 5, radius: 0 }) } }), 8, [.3, 1.1, .2], [0, 0, 0], TURN, 5],
    ['a group', group('Group', []), 20, [.3, 1.4, .2], [-20, 0, 0], null, 1],
  ]) {
    const shapes = pair(from, apart, holder), copy = linked(holder, at, { turn }), objects = enlarged([holder, ...shapes, copy], 25);
    const triangles = stlTriangles((await exportedSTL(objects, [copy])).stl), one = stlTriangles((await exportedSTL(enlarged(pair(from, apart, null), 25))).stl);
    assert.equal(openEdges(triangles), 0, said); near(volumeOf(triangles), times * volumeOf(one), .0001, said); judged++;
  }
  assert.equal(judged, 3);
});

test('an imported mesh is mirrored in its plane as before, but for its thinnest triangles, which stay', () => {
  // A flat bead: every triangle of it is thinner than what was left out before.
  const bead = new THREE.SphereGeometry(1, 24, 16), round = bead.getAttribute('position').array; round.forEach((v, i) => { if (Math.abs(v) < 1e-7) round[i] = 0; });
  bead.scale(1, 1e-9, 1); bead.translate(.3, 0, 0);
  const corners = geometry => { const p = geometry.getAttribute('position'), index = geometry.index, out = []; for (let i = 0; i < (index?.count ?? p.count); i++) { const at = index?.getX(i) ?? i; out.push(p.getX(at), p.getY(at), p.getZ(at)); } return Float32Array.from(out); };
  const open = openEdges(corners(symmetryGeometry(bead, new THREE.Matrix4()))); assert.equal(open, 0);
  // What lies in the plane of an open sheet stays there, once.
  const sheet = new THREE.PlaneGeometry(1, 1).rotateY(Math.PI / 2); assert.equal(symmetryGeometry(sheet, new THREE.Matrix4()).getAttribute('position').count, 6);
  // And of a body's own surface it goes: it is the wall between the body and its mirror image.
  assert.equal(symmetryGeometry(sheet, new THREE.Matrix4(), .01).getAttribute('position').count, 0);
});
