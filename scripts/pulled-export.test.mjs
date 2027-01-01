import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { converted, createVolumeKernel, isSDF, page, sdfJobObjects, sphere, wasm } from './slice-kit.mjs';
import { rng, seeded } from './slice-search-kit.mjs';
import { carried, pull } from './pulled-kit.mjs';
import { enlarged, exportedSTL, shellsOf, stlTriangles, printReady } from './slice-export-kit.mjs';

// A pulled form's file (src/volume.ts deformPrimitive). A plain shape that a Field bends is converted from its own mesh, bent,
// and only the corners of that mesh were bent: what a small pull drew out between them was cut off, and what it drew out
// thinner than the Detail's step was lost on the way. A horn 10 mm wide and 25 long left the file 6 mm shorter than it stood
// on the screen at Detail 1, and 1.7 mm at Detail 2 (31 December).
//
// Wrong versions of the rule for the step, each seen to fail here: each pull judged by itself; every earlier pull counted,
// wherever it stands; an eighth of its reach always; all of the horn wherever it is taken hold of; not in its own reaches,
// or the reaches the wrong way round; the Strength forgotten; the path as wide as the reach; a later pull at its foot
// counted too; both counted where two paths meet; by the square root, or in proportion; from four reaches on; the last
// pull decides; the size of its Field forgotten; the move not brought to its place; what is no number let through; only
// what the pull before drew itself; past the tip, however far; seven steps; the tip where the pull took hold. And of its
// use: no finer step at export; finer than the finest Detail; the sides not parted; parted only where a whole step off;
// four steps; the step in the world, not the shape's; the finer step for a preview too. And of how far the converter takes
// it: not asked at all (the plate refused); its Detail's own step at the first refusal; the kernel's word alone, or the room
// alone; twice as coarse at a time; past its Detail's own step; the answer turned round; judged at the step after; judged
// as if the job held nothing. (A third coarser at a time, where it is a tenth, passes: it is only a little coarser.) And of
// the specks, which the kernel leaves out (rust/src/field.rs without_specks, with its own tests and their wrong versions):
// none left out (a needle aslant in seven shells); left out where they are all there is (a needle's tip gone with its Slice); taken out where the mesh is remade finer, or by other joins than the mesher's (a needle out of a converted ball).
const { reachStep, executeVolumeJob } = await load('volume');
const { sdfFormParts } = await load('sdf');
const { volumeDetailSettings } = await load('volume-quality'), { defaultVolumeSettings } = await load('volume-types');

/** A pull as a job holds one: a Field about `at`, `reach` wide, its middle moved by `move`. */
const pulled = (at, move, reach = 1, more = {}) => ({ id: 'pull', kind: 'field', matrix: new THREE.Matrix4().makeTranslation(...at).toArray(),
  data: { radius: reach, strength: 1, translation: move, rotation: [0, 0, 0], scale: [1, 1, 1], flow: true, ...more } });
const near = (step, looked, what) => assert(Math.abs(step - looked) < 5e-5, `${what}: a step of ${step} where ${looked} was looked for`);

test('a pull asks a step by how far it draws the clay out: an eighth of its reach from five reaches on, and a larger one the shorter it is', () => {
  near(reachStep([pulled([0, 0, 0], [0, 5, 0])]), .125, 'five reaches');
  near(reachStep([pulled([0, 0, 0], [0, 10, 0])]), .125, 'ten reaches');
  near(reachStep([pulled([0, 0, 0], [0, 2, 0])]), .18367, 'two reaches');
  near(reachStep([pulled([0, 0, 0], [0, 1, 0])]), .24574, 'one reach');
  near(reachStep([pulled([0, 0, 0], [.3, .4, 0])]), .32878, 'half a reach, aslant');
  near(reachStep([pulled([3, 1, 2], [0, 10, 0], 2)]), .25, 'twice as large in all');
  const grown = pulled([0, 0, 0], [0, 5, 0]); grown.matrix = new THREE.Matrix4().makeScale(3, 3, 3).setPosition(4, 5, 6).toArray();
  near(reachStep([grown]), .375, 'its Field three times as large');
  // (What its Strength leaves of the move is what draws the clay out.)
  near(reachStep([pulled([0, 0, 0], [0, 10, 0], 1, { strength: .5 })]), .125, 'ten reaches at half strength');
  near(reachStep([pulled([0, 0, 0], [0, 10, 0], 1, { strength: .2 })]), .18367, 'ten reaches at a fifth');
});

test('what draws nothing out asks no step', () => {
  const still = [0, 0, 0], lattice = { id: 'cage', kind: 'lattice', matrix: new THREE.Matrix4().toArray(), offsets: [] };
  for (const [what, bends] of Object.entries({ nothing: [], 'a Lattice': [lattice], 'a turn': [pulled(still, still, 1, { rotation: [0, 90, 0] })], 'a scale': [pulled(still, still, 1, { scale: [.2, .2, .2] })],
    'a Field with no reach': [pulled(still, [0, 5, 0], 0)], 'a pull at no strength': [pulled(still, [0, 5, 0], 1, { strength: 0 })], 'a move that is no number': [pulled(still, [0, NaN, 0])],
    'a Field pressed flat': [{ ...pulled(still, [0, 5, 0]), matrix: new THREE.Matrix4().makeScale(1, 0, 1).toArray() }] }))
    assert.equal(reachStep(bends), Infinity, what);
  // (And beside a pull, it leaves that pull's step as it is.)
  near(reachStep([lattice, pulled(still, [0, NaN, 0]), pulled(still, [0, 2, 0]), pulled(still, still, 1, { rotation: [0, 90, 0] })]), .18367, 'a pull among them');
});

test('of several pulls that stand apart, the one that asks the smallest step decides', () => {
  near(reachStep([pulled([0, 0, 0], [0, 1, 0]), pulled([10, 0, 0], [0, 2.5, 0]), pulled([20, 0, 0], [0, .5, 0])]), .16724, 'three of a kind');
  // (A pull 2 wide drawn out twice its reach asks 0.367, one 1 wide drawn out once 0.246.)
  near(reachStep([pulled([0, 0, 0], [0, 4, 0], 2), pulled([10, 0, 0], [0, 1, 0])]), .24574, 'a broad one and a small one');
  // (Ten nudges spread about, a quarter of their reach each: counted together they were 2.5 reaches, and asked 0.167.)
  const nudges = Array.from({ length: 10 }, (_, i) => pulled([3 * i, 0, 0], [0, .25, 0]));
  near(reachStep(nudges), reachStep(nudges.slice(0, 1)), 'ten nudges as one');
});

test('a pull that takes hold of the horn an earlier one drew out counts what that one drew, the more the nearer its tip', () => {
  const first = pulled([0, 0, 0], [0, 2.5, 0]), alone = .16724;
  near(reachStep([first, pulled([0, 2.5, 0], [0, 2.5, 0])]), .125, 'two of 2.5 reaches, the second at the tip of the first: as one of five');
  near(reachStep([0, 1, 2, 3, 4].map(i => pulled([0, i, 0], [0, 1, 0]))), .125, 'five of one reach');
  // (The third stands on the first one's path and on the second one's: it counts the more of the two, 0.8, not both, 1.2.)
  near(reachStep([0, 1, 2].map(i => pulled([0, i * .4, 0], [0, .4, 0]))), .22763, 'three of 0.4');
  near(reachStep([first, pulled([.4, 2.5, 0], [0, 2.5, 0])]), .125, 'beside the tip, within half the reach');
  near(reachStep([first, pulled([0, 2.9, 0], [0, 2.5, 0])]), .125, 'past the tip, within half the reach');
  near(reachStep([first, pulled([.75, 2.5, 0], [0, 2.5, 0])]), alone, 'beside the tip, farther than half the reach');
  near(reachStep([first, pulled([0, 3.25, 0], [0, 2.5, 0])]), alone, 'past the tip, farther than half the reach');
  // (What stands where the later one's tip will be was not there to be drawn out when the earlier one was made.)
  near(reachStep([pulled([0, 2.5, 0], [0, 2.5, 0]), first]), alone, 'the other way round');
  near(reachStep([first, pulled([0, 1.25, 0], [2.5, 0, 0])]), .14105, 'halfway up the horn: half of what drew it, 3.75 in all');
  near(reachStep([first, pulled([0, 0, 0], [2.5, 0, 0])]), alone, 'at its foot: nothing of it');
  // (In its own reaches: the broad one drew its clay out twice its reach of 4, which is half a reach to a pull 1 wide.)
  near(reachStep([pulled([0, 0, 0], [0, 8, 0], 4), pulled([0, 8, 0], [0, 1, 0])]), .20726, 'a small pull at the tip of a broad one: 1.5 reaches in all');
  near(reachStep([pulled([0, 0, 0], [0, 5, 0], 1, { strength: .5 }), pulled([0, 2.5, 0], [0, 2.5, 0])]), .125, 'the tip of a pull at half strength is where it has come');
});

/** A ball 50 mm across with a horn drawn straight up out of it, `reach` mm about the place it is taken hold of and `moved`
 * mm long, in `pulls` soft pulls, each at the tip the one before drew out. The objects, and how high the tip is drawn. */
function horned(reach, moved, pulls = 1) {
  const ball = sphere(0, 'Ball'), objects = [ball]; let at = new THREE.Vector3(.003, 1, 0).normalize().toArray();
  for (let i = 0; i < pulls; i++) { const bend = pull(ball, null, { at: [...at], move: [0, moved / 25 / pulls, 0], radius: reach / 25, name: `Soft move ${i + 1}` }); objects.push(bend); at = [...carried(at, bend)]; }
  enlarged(objects, 25); for (const object of objects) object.updateMatrixWorld(true);
  return { objects, drawn: at[1] * 25 };
}
const top = triangles => { let most = -Infinity; for (let k = 1; k < triangles.length; k += 3) most = Math.max(most, triangles[k]); return most; };
/** The same ball with `count` nudges spread over it, each of a quarter of its reach of 5 mm. */
function nudged(count) {
  const ball = sphere(0, 'Ball'), objects = [ball];
  for (let i = 0; i < count; i++) { const turn = i * 2.399963, y = 1 - (i + .5) / 5, flat = Math.sqrt(1 - y * y), at = [flat * Math.cos(turn), y, flat * Math.sin(turn)];
    objects.push(pull(ball, null, { at, move: at.map(value => value * .05), radius: .2, name: `Soft move ${i + 1}` })); }
  enlarged(objects, 25); for (const object of objects) object.updateMatrixWorld(true);
  return objects;
}
const triangleCount = async (objects, detail) => stlTriangles((await exportedSTL(objects, [], { resolution: detail })).stl).length / 9;

test('a horn drawn out of a ball stands in the file as high as it is drawn, at a low Detail too', { timeout: 300_000 }, async () => {
  // (As it was: 5.6, 1.3, 0.5, 0.8 and 0.6 mm short, and the horn in five pulls 7.4. With each pull judged by itself, that last
  // one 6.0. At Detail 3 the step is an eighth of this reach as it is: there the parted sides alone make the difference.)
  for (const [detail, reach, moved, pulls] of [[1, 5, 25, 1], [2, 5, 25, 1], [3, 5, 25, 1], [1, 10, 50, 1], [1, 5, 10, 1], [1, 5, 25, 5]]) {
    const { objects, drawn } = horned(reach, moved, pulls), triangles = stlTriangles((await exportedSTL(objects, [], { resolution: detail })).stl), short = drawn - top(triangles);
    assert(Math.abs(short) < .3, `Detail ${detail}, a horn ${reach * 2} mm wide drawn out ${moved} mm in ${pulls}: ${short.toFixed(2)} mm short of ${drawn.toFixed(2)}`);
    assert.equal(printReady(triangles).said, 'print ready', `Detail ${detail}, reach ${reach}, drawn ${moved} in ${pulls}`);
  }
});

/** How many triangles each shell of a file holds, the largest first. */
const shellSizes = triangles => shellsOf(triangles).map(shell => shell.length).sort((a, b) => b - a);

test('a horn drawn aslant is in the file in one piece: as long as drawn, or as far as it is thick enough for the lattice, and nothing lies loose beyond', { timeout: 300_000 }, async () => {
  // A horn out of a ball 50 mm across, `reach` mm about where it is taken hold of, drawn 25 mm along `way`. One of 5 mm is
  // 1.5 mm thick a millimetre from its tip, and stands whole. One of 2.5 mm is a needle: 0.75 mm thick at 15 mm and 0.5 at
  // its tip, under two steps of the 0.45 mm it is sampled at (the finest Detail's step, which is as fine as a pull makes a
  // file), and the lattice catches its end only here and there.
  // (As it was: the needle's end lay in the file as beads, each a closed shell of its own: 7 shells along the first way and
  // 3 along the second, the loose ones of 24 to 104 triangles; so at every Detail on the page before, which had 1 to 44
  // such specks in a fifth of all files with thin pulls. The horns that stand along an axis, above, never showed one. With
  // no finer step for a pull, the needle is 19 mm short and the horn of 5 mm nearly 5. And what hangs on the form stays, by
  // however thin a thread: a rule that held samples to be joined along the lattice's lines alone, and not aslant as the
  // mesher joins them, took 4.9 mm more off the needle along the second way, all of it in one piece with the ball.)
  // (`least`: the needle's end is not in the file, or this would try no rule for specks.)
  // (The needles once more with a Blend of 6 mm, which the page gives every new shape. No test or search of a pulled form's
  // file had had more than a quarter of a millimetre, until a reader asked on 1 January: the kits make a scene 25 times as
  // large, and leave its Blends as they are.)
  for (const [way, reach, least, most, blend = .25] of [[[1, 2, .5], 2.5, 1, 8.5], [[.3, 1, .7], 2.5, 1, 5], [[1, 2, .5], 5, -.3, .3], [[1, 2, .5], 2.5, 1, 8.5, 6], [[.3, 1, .7], 2.5, 1, 5, 6]]) {
    const along = new THREE.Vector3(...way).normalize(), ball = sphere(0, 'Ball'), at = along.toArray();
    ball.userData.sdf.blend = blend;
    const bend = pull(ball, null, { at, move: along.clone().multiplyScalar(1).toArray(), radius: reach / 25 }), drawn = new THREE.Vector3(...carried(at, bend)).dot(along) * 25, objects = [ball, bend];
    enlarged(objects, 25); for (const object of objects) object.updateMatrixWorld(true);
    const triangles = stlTriangles((await exportedSTL(objects, [], { resolution: 1 })).stl), shells = shellSizes(triangles);
    let far = -Infinity; for (let k = 0; k < triangles.length; k += 3) far = Math.max(far, triangles[k] * along.x + triangles[k + 1] * along.y + triangles[k + 2] * along.z);
    const what = `a horn of ${reach} mm drawn 25 along ${way}, its Blend ${blend} mm`;
    assert.equal(shells.length, 1, `${what}: ${shells.length} shells, the loose ones of ${shells.slice(1, 9)} triangles`);
    assert(drawn - far > least && drawn - far < most, `${what}: ${(drawn - far).toFixed(2)} mm short of ${drawn.toFixed(2)}`);
    assert.equal(printReady(triangles).said, 'print ready', what);
  }
});

test('the tip that a Slice takes off a needle is still in the file, a solid of its own', { timeout: 300_000 }, async () => {
  // A needle of 2.5 mm drawn 25 straight up stands along a line of the lattice, and is whole. A Slice 18 mm out takes its
  // last 7 mm off: a row of samples one or two wide, which is a speck by the kernel's rule, and all that its piece holds.
  // Where nothing else would be left, nothing is taken out. (As it was with the rule and no such care: the needle ended
  // at the cut, and the file held one solid. On the page before, the needle was 8.6 mm long, and the tip's solid empty.)
  const objects = seeded(rng(5), () => {
    const ball = sphere(0, 'Ball'); ball.userData.sdf.blend = 0;
    const all = [ball, pull(ball, null, { at: [0, 1, 0], move: [0, 1, 0], radius: .1 })], tools = page(all, { slice: true });
    tools.selection.select([ball]); tools.cut(tools.pixel(-2, 1.72), tools.pixel(2, 1.72)); return all;
  });
  enlarged(objects, 25); for (const object of objects) object.updateMatrixWorld(true);
  const made = await exportedSTL(objects, [], { resolution: 1 }), triangles = stlTriangles(made.stl), shells = shellSizes(triangles);
  let top = -Infinity; for (let k = 1; k < triangles.length; k += 3) top = Math.max(top, triangles[k]);
  assert.equal(made.told.solids, 2); assert.equal(shells.length, 2, `shells of ${shells} triangles`);
  assert(shells[1] > 100 && top > 49, `the tip: ${shells[1]} triangles, and the file reaches ${top} mm up`);
  assert.equal(printReady(triangles).said, 'print ready');
});

test('the tip that a Slice takes off a needle is in the file beside a larger piece too', { timeout: 300_000 }, async () => {
  // The same needle, and 15 mm beside it a horn of 10 mm drawn 30; a Slice 17.3 mm above the ball takes the tips off both.
  // The far side's solid holds two pieces, and the needle's is the small one. It hangs on nothing there, and stays.
  // (As it was with a rule that took every small thin piece out where a larger one was left: the needle's tip, 548
  // triangles and 7 mm of needle, was gone from the file, and nothing said so.)
  const objects = seeded(rng(5), () => {
    const ball = sphere(0, 'Ball'); ball.userData.sdf.blend = 0;
    const all = [ball, pull(ball, null, { at: [0, 1, 0], move: [0, 1, 0], radius: .1 }), pull(ball, null, { at: [.6, .8, 0], move: [0, 1.2, 0], radius: .4, name: 'Soft move 2' })], tools = page(all, { slice: true });
    tools.selection.select([ball]); tools.cut(tools.pixel(-2, 1.692), tools.pixel(2, 1.692)); return all;
  });
  enlarged(objects, 25); for (const object of objects) object.updateMatrixWorld(true);
  const made = await exportedSTL(objects, [], { resolution: 1, alone: true }), triangles = stlTriangles(made.stl), shells = shellsOf(triangles).sort((a, b) => b.length - a.length);
  assert.equal(made.told.solids, 2); assert.equal(shells.length, 3, `shells of ${shells.map(shell => shell.length)} triangles`);
  // (Each shell: the numbers of its triangles.) The smallest is the needle's tip: about the needle's line, from the cut to its end.
  let low = Infinity, high = -Infinity, aside = 0;
  for (const t of shells[2]) for (let corner = 0; corner < 9; corner += 3) { const k = t * 9 + corner; low = Math.min(low, triangles[k + 1]); high = Math.max(high, triangles[k + 1]); aside = Math.max(aside, Math.hypot(triangles[k], triangles[k + 2])); }
  assert(shells[2].length > 300 && shells[1].length > 3000, `the two tips: ${shells[2].length} and ${shells[1].length} triangles`);
  assert(aside < 1 && low > 41.8 && low < 42.8 && high > 49, `the needle's tip: within ${aside} mm of its line, from ${low} to ${high} mm up`);
  // (Each solid by itself, as Mesh Master takes the pieces of a Slice: the two lie a hundredth of a millimetre apart at the
  // cut and are no one mesh, and a check of the whole file as one welds corners of the one to the other's.)
  assert.equal(made.alone.size, 2);
  for (const [solid, its] of made.alone) assert.equal(printReady(its).said, 'print ready', `solid ${solid}`);
});

/** One converted mesh that holds a ball 50 mm across and, 6 mm beside it, a small loose ball `across` steps of its own
 * lattice wide (96 of them along the mesh), `place` quarters of a step on along the lattice's diagonal: the scene, the
 * small ball's middle and its radius, in millimetres. With a Blend of `blend` mm. */
function withLooseBall(across, place, blend = 0) {
  let r = across * 2.3 / 96 / 2; for (let turn = 0; turn < 20; turn++) r = across * (2.24 + 2 * r) / 96 / 2;
  const step = (2.24 + 2 * r) / 96, shift = place * step / 4, centre = [1.24 + r + shift, shift, shift];
  const big = new THREE.IcosahedronGeometry(1, 12).getAttribute('position').array, little = new THREE.IcosahedronGeometry(r, 4).getAttribute('position').array.slice();
  for (let k = 0; k < little.length; k += 3) for (let axis = 0; axis < 3; axis++) little[k + axis] += centre[axis];
  const all = new Float32Array(big.length + little.length); all.set(big); all.set(little, big.length);
  const mesh = converted('Ball'); mesh.uuid = `id-loose-${across}-${place}-${blend}`; mesh.userData.sdf.blend = blend;
  mesh.geometry = mergeVertices(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(all, 3)));
  mesh.userData.volume = { voxelSize: step, previewVoxelSize: step, exportVoxelSize: step, bandVoxels: 4, memoryLimitMB: 1024 };
  const objects = [mesh]; enlarged(objects, 25); for (const object of objects) object.updateMatrixWorld(true);
  return { objects, centre: centre.map(value => value * 25), radius: r * 25, step: step * 25 };
}

test('a small part that lies loose beside a converted form is still in its file', { timeout: 300_000 }, async () => {
  // The small ball is 2.4 and 3 steps wide (1.44 and 1.81 mm, the step 0.6): a few samples, none of them with all six of its
  // neighbours inside, as a bead is. But it is 6 mm from the large ball, which is ten steps: it hangs on nothing, and is in
  // the mesh that was brought in. (As it was with a rule that took every such piece out where a larger one was left: gone
  // at 4 of 4 places 2.4 steps wide, and at 2 of 4 at 3.)
  // And with a Blend of 6 mm, as the page gives a new shape. A form that blends has its far samples capped, and they all
  // read the square root of three steps (rust/src/field.rs certified_cap). (As it was while the rule held samples within
  // a step and three quarters to be near the surface: it walked through all of them, and the small ball was gone again,
  // at 4 of 4 places and at 2 of 4. The reach is one step now, and is held under the cap whatever it is.)
  for (const blend of [0, 6]) for (const across of [2.4, 3]) for (let place = 0; place < 4; place++) {
    const { objects, centre, radius, step } = withLooseBall(across, place, blend), what = `a loose ball ${(2 * radius).toFixed(2)} mm wide, at place ${place}, the form's Blend ${blend} mm`;
    const triangles = stlTriangles((await exportedSTL(objects, [], { resolution: 1 })).stl), shells = shellSizes(triangles);
    let near = 0; for (let k = 0; k < triangles.length; k += 9) if (Math.hypot(triangles[k] - centre[0], triangles[k + 1] - centre[1], triangles[k + 2] - centre[2]) < radius + 2 * step) near++;
    assert.equal(shells.length, 2, `${what}: shells of ${shells} triangles`);
    assert(near >= 24 && near === shells[1], `${what}: ${near} triangles about its place, and a second shell of ${shells[1]}`);
    assert.equal(printReady(triangles).said, 'print ready', what);
  }
});

test('a needle out of a converted ball is in the file as far as it hangs together there, and as ever where the mesh is remade finer', { timeout: 300_000 }, async () => {
  // A converted ball 50 mm across (Balanced), which is sampled as it was before, with a needle of 2.5 mm drawn 25.
  // (As it was along the first way: 3 shells, the loose ones of 48 and 24 triangles, beyond a form that ends 12.09 mm short;
  // along the second one shell, 9.74 mm short. With Finer where detailed the finer lattice takes the true field about the
  // beads and joins them on: one shell, 9.22 mm short. Wrong versions seen to fail here: no rule for specks (3 shells);
  // samples held to be joined along the lattice's lines alone (the second 11.35 mm short); specks taken out where the mesh
  // is remade finer too (11.64 mm short).)
  for (const [way, finer, most] of [[[1, 2, .5], false, 12.5], [[.3, 1, .7], false, 10.2], [[1, 2, .5], true, 9.7]]) {
    const along = new THREE.Vector3(...way).normalize(), ball = converted('Ball'), at = along.toArray();
    ball.uuid = `id-ball-${way}-${finer}`;
    ball.geometry = mergeVertices(new THREE.BufferGeometry().setAttribute('position', new THREE.IcosahedronGeometry(1, 24).getAttribute('position')), 1e-6);
    ball.geometry.computeVertexNormals();
    ball.userData.volume = { ...volumeDetailSettings(2, 'balanced', defaultVolumeSettings(2)), ...(finer ? { finer: true } : {}) };
    ball.updateMatrixWorld(true);
    const bend = pull(ball, null, { at, move: along.toArray(), radius: .1 }), drawn = new THREE.Vector3(...carried(at, bend)).dot(along) * 25, objects = [ball, bend];
    enlarged(objects, 25); for (const object of objects) object.updateMatrixWorld(true);
    const triangles = stlTriangles((await exportedSTL(objects, [], { resolution: 1 })).stl), shells = shellSizes(triangles);
    let far = -Infinity; for (let k = 0; k < triangles.length; k += 3) far = Math.max(far, triangles[k] * along.x + triangles[k + 1] * along.y + triangles[k + 2] * along.z);
    const what = `a needle out of a converted ball along ${way}${finer ? ', Finer where detailed' : ''}`;
    assert.equal(shells.length, 1, `${what}: ${shells.length} shells, the loose ones of ${shells.slice(1, 9)} triangles`);
    assert(drawn - far > 1 && drawn - far < most, `${what}: ${(drawn - far).toFixed(2)} mm short of ${drawn.toFixed(2)}`);
    assert.equal(printReady(triangles).said, 'print ready', what);
  }
});

test('a pull makes its file no finer than the finest Detail does', { timeout: 300_000 }, async () => {
  // (A horn 5 mm wide drawn out 25: an eighth of its reach is 0.3 mm, finer than the finest Detail's step on this ball. Counted
  // against a ball that is only nudged: with the limit gone, the horned one came out as fine at the finest Detail as at the first.)
  const low = await triangleCount(horned(2.5, 25).objects, 1), plain = await triangleCount(nudged(1), 1), finest = await triangleCount(nudged(1), 4);
  assert(low > plain * 3 && low < finest * 1.1, `${low} triangles at Detail 1, where a ball that is only nudged has ${plain}, and ${finest} at Detail 4`);
});

test('only a file is made finer for a pull: what is meshed while the form is worked on is not', () => {
  const kernel = new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)));
  const step = objects => {
    const models = sdfFormParts(objects).filter(isSDF);
    const [made] = executeVolumeJob(wasm, createVolumeKernel(new WebAssembly.Instance(kernel).exports), { objects: sdfJobObjects(models, objects), settings: { resolution: 1, decimation: 0 }, indexed: true, quality: 'preview' });
    assert(made.vertices.length > 6000, `${made.vertices.length / 6} corners`);
    return made.step;
  };
  const horn = step(horned(2.5, 25).objects), nudge = step(nudged(1));
  assert(nudge > 0 && Math.abs(horn - nudge) < nudge * .01, `a step of ${horn} with a long thin horn, ${nudge} with a nudge`);
});

/** A flat box of `size` with soft pulls out of the middle of its top, each `[move, reach]`, at the size of the page (25 mm to one).
 * `id` and `aside`: a second one beside the first, so far along x. */
function plated(size, pulls, id = 'id-plate', aside = 0) {
  const plate = sphere(0, `Plate ${id}`); plate.userData.kind = 'sdf-cube'; plate.userData.sdf = { blend: 0, operation: 'union', width: size[0], height: size[1], depth: size[2] };
  plate.uuid = id; plate.position.x = aside; plate.updateMatrixWorld();
  const objects = [plate, ...pulls.map(([move, radius], i) => pull(plate, null, { at: [aside, size[1] / 2, 0], move, radius, name: `Soft move ${id} ${i + 1}` }))];
  objects.slice(1).forEach((bend, i) => { bend.uuid = `${id}-pull-${i + 1}`; });
  enlarged(objects, 25); for (const object of objects) object.updateMatrixWorld(true);
  return objects;
}

test('a pull is given its finer step only as far as the converter takes it: a flat shape with a hair pulled out of it is exported as ever', { timeout: 300_000 }, () => {
  const kernel = new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)));
  /** The step its file is sampled at, on a kernel of its own, which says that it holds `held` bytes more than it does. */
  const step = (objects, detail, held = 0) => {
    const models = sdfFormParts(objects).filter(isSDF), own = createVolumeKernel(new WebAssembly.Instance(kernel).exports);
    const nano = new Proxy(own, { get(target, key) { if (key === 'memoryBytes') return target.memoryBytes + held; const value = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value; } });
    const [made] = executeVolumeJob(wasm, nano, { objects: sdfJobObjects(models, objects), settings: { resolution: detail, decimation: 0 }, indexed: true, quality: 'export', outgoing: true });
    return made.step;
  };
  const PLATE = [2.4, .5, 2], SLAB = [3.2, .3, 3.2], hair = [[0, .3, 0], .04];
  // A hair 1 mm wide drawn out 7.5 mm asks for the finest Detail's step, 0.134 mm on this plate: 17 million samples, where
  // the converter takes 16. (As it was before any finer step: 0.375 and 0.268 mm. With the finer step and nothing asked of
  // the converter, every one of these was refused: "Voxel resolution exceeds the 16-million-sample CPU limit.")
  for (const [what, size, pulls, detail, most] of [['a plate with a hair', PLATE, [hair], 1, .25], ['a plate with a hair', PLATE, [hair], 2, .25],
    ['a slab with a hair', SLAB, [hair], 1, .3], ['a plate with a horn 3 mm wide', PLATE, [[[0, .3, 0], .06]], 1, .25]]) {
    const came = step(plated(size, pulls), detail);
    assert(came > .13 && came < most, `${what}, Detail ${detail}: sampled at ${came?.toFixed(4)} mm, where finer than ${most} was looked for`);
  }
  // And only as far as the memory it has takes it: beside 700 MiB that the job cannot let go of, the step that the
  // converter's samples allow needs 201 MB, where 155 are left for a conversion. (Judged by the samples alone, it was
  // refused: "Converting this mesh at this detail needs about 201 MB, and its RAM allowance leaves 155 MB".)
  const beside = step(plated(PLATE, [hair]), 1, 700 * 1024 * 1024);
  assert(beside > .13 && beside < .37, `a plate with a hair beside 700 MiB, Detail 1: sampled at ${beside?.toFixed(4)} mm, where finer than its own 0.375 was looked for`);
  // And beside what the job itself holds by then: the second of two such plates is judged with the first one's distances
  // kept. (Judged as if the job held nothing, both of these were refused: "needs about 201 MB … leaves 193 MB".)
  for (const held of [600, 680]) {
    const second = step([...plated(PLATE, [hair]), ...plated(PLATE, [hair], 'id-plate-2', 4)], 1, held * 1024 * 1024);
    assert(second > .13 && second < .37, `two plates with a hair each beside ${held} MiB, Detail 1: sampled at ${second?.toFixed(4)} mm, where finer than their own 0.375 was looked for`);
  }
  // Where the converter does not take its Detail's own step either, it is refused as ever: the pull's step is never made
  // coarser than that. (A plate with a tall broad pull at Detail 3, with and without the hair.)
  const tall = [[0, 1.2, 0], .3];
  for (const pulls of [[tall], [tall, hair]])
    assert.throws(() => step(plated(PLATE, pulls), 3), /16-million-sample/, `${pulls.length} pulls`);
});

test('nudges make no file finer, however many they are', { timeout: 300_000 }, async () => {
  // (With every pull given an eighth of its reach, ten nudges made the file four times as large, 181,000 triangles for 45,000;
  // counted together, twice.)
  const one = await triangleCount(nudged(1), 1), ten = await triangleCount(nudged(10), 1);
  assert(one > 20000 && ten < one * 1.15, `${ten} triangles with ten nudges, ${one} with one`);
});
