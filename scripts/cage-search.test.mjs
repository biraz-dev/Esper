import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import * as THREE from 'three';
import { elevenCages, labScripts } from './cage-grids.mjs';
import { censusPoses } from './cage-poses.mjs';
import { foldOf, idsOf, levelFor, plantFound, plantedSmall, refusalWords, searchScenes, volumeChecks, withIds } from './cage-search-kit.mjs';

// The random search for Cages (scripts/cage-search.mjs, run by hand) as scripts/cage-search-kit.mjs makes its scenes:
// its stage 1 scenes as they were, the census's poses as they were, scenes drawn sound, the level each scene is made
// at, the ids each is made with, what it says of a Cage the page refuses, the yardstick each volume is held to, and the
// fault it plants to show that it finds one, judged by what it moves.

const scripts = labScripts(), cages = elevenCages(scripts);
const fingerprint = items => {
  const hash = createHash('sha256');
  for (const item of items) hash.update(JSON.stringify(item));
  return hash.digest('hex').slice(0, 16);
};

// Census poses 1 to 300 as scripts/cage-census.mjs made them before its pose maker moved to scripts/cage-poses.mjs
// (their fingerprint taken then, from that maker's own text).
// Seen failing: before cage-poses.mjs existed; and on a maker seeded with seed * 7919 + 18.
test('the census\'s wild poses are the census\'s own, from the module the search shares', () => {
  const pose = censusPoses(scripts, cages);
  assert.equal(fingerprint(Array.from({ length: 300 }, (_, i) => pose(i + 1))), '3cf26f6af5b58c30');
});

// With no reach named, the search makes stage 1's 42 scenes as stage 1's own script made them (their fingerprint taken
// from its sceneOf before it moved: each cage's record, how many points moved, what is done to it, the scene made round
// a stand-in on a fixed box, and the Slice's line), and they split as stage 1's reviewers split them.
// Seen failing: before cage-search-kit.mjs existed; on scenes that move one to four points with no reach named (a
// wider search's draws taken for stage 1's); and on a fold check that takes the saved record for the posed one.
test('with no reach named, the search makes stage 1\'s scenes, 21 sound, 11 folded as saved and 10 by the drag', () => {
  const sceneOf = searchScenes(scripts, cages), bounds = new THREE.Box3(new THREE.Vector3(-10, -5, -20), new THREE.Vector3(10, 15, 20));
  const tally = {}, made = [];
  for (let seed = 1; seed <= 42; seed++) {
    const scene = sceneOf(seed), objects = scene.made(new THREE.Mesh(), bounds, 2);
    made.push([scene.name, scene.record, scene.moves, scene.thing,
      objects.map(o => [{ ...o.userData, parentId: o.userData.parentId ? 'set' : null }, o.position.toArray(), o.quaternion.toArray(), o.scale.toArray()]),
      scene.line(bounds).map(v => v.toArray())]);
    const fold = foldOf(scripts, scene.base, scene.record);
    tally[fold] = (tally[fold] ?? 0) + 1;
  }
  assert.equal(fingerprint(made), STAGE_ONE_SCENES);
  assert.deepEqual(tally, { sound: 21, 'folded as saved': 11, 'folded by the drag': 10 });
});
const STAGE_ONE_SCENES = '2c8b4a85334fcb87';

// With a reach, odd scenes are the census's poses of their own number, and even ones move one to four points.
// Seen failing: on scenes that took the census pose of the scene's number plus one.
test('with a reach, odd scenes are the census\'s poses and even ones move one to four points', () => {
  const sceneOf = searchScenes(scripts, cages, .5), pose = censusPoses(scripts, cages), counts = new Set();
  let unlike = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const scene = sceneOf(seed);
    if (seed % 2) { const [name, how, record] = pose(seed); if (scene.name !== name || scene.how !== how || fingerprint([scene.record]) !== fingerprint([record])) unlike++; }
    else counts.add(scene.moves);
  }
  assert.equal(unlike, 0);
  assert.deepEqual([...counts].sort(), [1, 2, 3, 4]);
});

// Grids at Balanced, Fine and Extra fine, as the engine would make them for a cage some of whose levels the page
// refuses (cageDetailRefusal: past 16.8 million samples, or 512 nodes along a side).
// Seen failing: on a choice among all three levels (a refused one taken), and on one that always takes the finest
// allowed (Balanced never taken where Fine is allowed).
test('each scene takes a level the page allows it, at random among those it allows', () => {
  const size = (dims, step) => ({ dims, step });
  const all = [size([100, 100, 100], 1), size([133, 133, 133], .75), size([200, 200, 200], .5)];
  const noExtraFine = [size([100, 100, 100], 1), size([200, 200, 200], .75), size([600, 100, 100], .5)];
  const onlyBalanced = [size([200, 200, 200], 1), size([270, 270, 270], .75), size([400, 400, 400], .5)];
  const taken = sizes => {
    const ids = new Set();
    for (let seed = 1; seed <= 200; seed++) ids.add(levelFor(seed, sizes).level.id);
    return [...ids].sort().join(' ');
  };
  assert.equal(taken(all), 'balanced extra-fine fine');
  assert.equal(taken(noExtraFine), 'balanced fine');
  assert.equal(taken(onlyBalanced), 'balanced');
  // A level held for every scene: where it is refused, the finest allowed.
  assert.equal(levelFor(1, noExtraFine, 'extra-fine').level.id, 'fine');
  assert.equal(levelFor(1, all, 'fine').level.id, 'fine');
});

// The planted fault: the stored grid made 1% small, its step with it, nothing else (the Cage's own surface, the
// yardstick, and its box left as they were), about a point near the form's middle chosen so that every node keeps its
// place in whole steps from the Cage's origin. A Cage alone is exported in its own frame (volume.ts, a lone volume
// moved rigidly), on a lattice its grid's nodes lie on; a plant that moves them off it adds the export's sampling
// between nodes to the plant. Made 1% small about the grid's middle, as it was, scene 185 (Pinched curl, spike, at
// Balanced) came out 0.78% smaller where its grid was 2.97% smaller, 239 1.64% and 267 2.37% (so 185 was "not
// found"). About the Cage's origin, every node keeps its place, but a form far from the origin moves: scene 143's, a
// speck 0.03 mm long 9 mm from it, went 0.09 mm, off its surface's box, and nothing was exported. About a whole
// multiple of 99 steps from the origin (99 = 0.99 / 0.01), nearest the middle of the form's box, every node keeps its
// place and the form moves at most half a step: all seven of those scenes 2.97% smaller (measured).
// Seen failing: on the plant as it was (about the grid's middle: its first nodes 0.32, 0.04 and 5.1 steps off their
// places), on one about the Cage's origin (the form 5.1 steps off its place), on one that shrinks the step and leaves
// the first node where it was, and on one that leaves the step the export takes as it was.
test('the planted fault makes a Cage\'s grid 1% small near its own place, every node kept on its lattice', () => {
  const grid = new Uint8Array(160), view = new DataView(grid.buffer);
  [40, 50, 60].forEach((nodes, axis) => view.setInt32(8 + 4 * axis, nodes, true));
  [3, -7, 120].forEach((first, axis) => view.setFloat64(32 + 8 * axis, first, true));
  view.setFloat64(56, .25, true);
  const box = [2.5, -6.25, 121, 9.5, 4.5, 133.5];
  const built = { grid, voxel: .25, triangles: new Float32Array(9), bounds: box.slice() }, small = plantedSmall(built);
  const read = bytes => {
    const at = new DataView(bytes.buffer, bytes.byteOffset), step = at.getFloat64(56, true);
    return [0, 1, 2].map(axis => { const first = at.getFloat64(32 + 8 * axis, true), nodes = at.getInt32(8 + 4 * axis, true); return { first, step, place: first / step, span: (nodes - 1) * step, nodes }; });
  };
  const before = read(grid), after = read(small.grid);
  const span = before.map((axis, i) => Math.abs(after[i].span / axis.span - .99));
  assert.ok(Math.max(...span) < 1e-12, `the grid is not 1% small: ${span}`);
  const off = before.map((axis, i) => { const moved = after[i].place - axis.place; return Math.abs(moved - Math.round(moved)); });
  assert.ok(Math.max(...off) < 1e-9, `a node is off the lattice, by ${off} of a step`);
  // Where the middle of the form's box goes: x to c + (x - c) * 0.99, about the point c the plant took.
  const went = before.map((axis, i) => {
    const centre = (after[i].first - .99 * axis.first) / (1 - .99), middle = (box[i] + box[i + 3]) / 2;
    return Math.abs((1 - .99) * (centre - middle)) / axis.step;
  });
  assert.ok(Math.max(...went) <= .5 + 1e-9, `the form moved ${went} steps off its place`);
  assert.deepEqual(after.map(axis => axis.nodes), [40, 50, 60]);
  assert.equal(small.voxel, .25 * .99);
  assert.equal(new DataView(grid.buffer).getFloat64(56, true), .25, 'the Cage\'s own grid is left as it was');
  assert.equal(small.triangles, built.triangles);
  assert.deepEqual(small.bounds, box, 'its box left as it was');
});

// Drawn sound (CAGE_SEARCH_FOLD=sound): every scene's cage is one of the nine sound as saved (not the Needle or the
// Pinched curl), taken by the scene's own number, and its points are moved again, from draws of their own, until the
// lab's check finds it sound; the same scene for the same number every time. (Of the 300 scenes of the first stage 1c
// search, only 33 were sound: its failures were nearly all in folded poses.)
// Seen failing: before the search could draw them; on a search that leaves a scene out where its pose folds (numbers
// with no scene); on one that keeps the census's wild poses for odd scenes; and on one that takes all eleven cages.
test('drawn sound, every scene is sound and the same every time, each of the nine cages sound as saved taken', () => {
  const sceneOf = searchScenes(scripts, cages, .5, { fold: 'sound' }), taken = new Map();
  let folded = 0, unlike = 0, missing = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const scene = sceneOf(seed);
    if (!scene) { missing++; continue; }
    if (foldOf(scripts, scene.base, scene.record) !== 'sound') folded++;
    if (fingerprint([sceneOf(seed).record]) !== fingerprint([scene.record])) unlike++;
    taken.set(scene.name, (taken.get(scene.name) ?? 0) + 1);
  }
  assert.equal(missing, 0, 'every number has its scene');
  assert.equal(folded, 0, 'every scene is sound');
  assert.equal(unlike, 0, 'the same scene for the same number');
  const nine = cages.filter(([, base]) => foldOf(scripts, base, base) === 'sound').map(([name]) => name).sort();
  assert.equal(nine.length, 9);
  assert.equal([...taken.keys()].sort().join(', '), nine.join(', '));
  assert.throws(() => searchScenes(scripts, cages, .5, { fold: 'folded' }), /sound/);
});

// Each scene's ids come from its own number and its draw, whatever was made before it. three.js deals ids from
// Math.random, and shapes fold in the order of their ids, so a verdict changed with them from run to run: scene 98
// alone failed the print check under 2 of 6 seeds of Math.random. The stand (the Cage, or its To SDF mesh) is given
// the first id, whatever its making drew, so that both hold the same ids in the same places.
// Seen failing: before the search drew them; on ids drawn once for the whole run (scene 5 made after scenes 1 to 4
// took other ids than scene 5 made first); on a stand that keeps the id it was made with; and on Math.random left
// seeded after a scene.
test('a scene\'s ids come from its own number and draw, whatever was made before it', () => {
  const sceneOf = searchScenes(scripts, cages, .5), bounds = new THREE.Box3(new THREE.Vector3(-10, -5, -20), new THREE.Vector3(10, 15, 20));
  const made = (seed, draw, stand = new THREE.Mesh()) => sceneOf(seed).made(stand, bounds, 2, idsOf(seed, draw)).map(object => object.uuid).join(' ');
  // (Scene 5 is shelled deeper than its band: a Shell group and its Cage.)
  const first = made(5, 0);
  for (let seed = 1; seed <= 4; seed++) made(seed, 0);
  assert.equal(made(5, 0), first);
  assert.equal(made(5, 0, new THREE.Mesh(new THREE.BufferGeometry())), first, 'a stand whose making drew more ids');
  assert.notEqual(made(5, 1), first);
  const random = Math.random;
  withIds(idsOf(5, 0), () => new THREE.Mesh());
  assert.equal(Math.random, random, 'Math.random as it was');
  assert.throws(() => withIds(idsOf(5, 0), () => { throw new Error('stopped'); }), /stopped/);
  assert.equal(Math.random, random, 'Math.random as it was after a scene that stopped');
});

// What the search says of a Cage the page refuses: cagesSettled tells why in words on this branch, and as its name with
// the words on the page's branch (cage-1c-page); the search says the words either way.
// Seen failing: on the refusal put into the line as it comes ('[object Object]' for the page's branch).
test('a refused Cage is said in words, as either branch tells it', () => {
  assert.equal(refusalWords('the engine could not make it'), 'the engine could not make it');
  assert.equal(refusalWords({ name: 'Cage', reason: 'the engine could not make it' }), 'the engine could not make it');
});

// Each volume check says which yardstick it used: the Cage alone, held to its own surface (the engine's triangles, at
// the scene's size), and the scene, held to the same scene with its To SDF mesh, which converts a thin form up to 5%
// small. The planted fault is judged by what it moved: the Cage alone, planted, beside the same unplanted.
// Seen failing: before the search held a Cage alone to its own surface; on the scene held to its To SDF mesh alone
// (scene 193, thin and shelled at Fine: the Cage 592.0 mm3, its own surface 593.9, its To SDF mesh 564.5, so "apart"
// with no fault); and on a plant judged by how far the planted scene lies from its yardstick (scene 185, 2.70% apart
// before the plant and 2.08% after, "found"; scene 285, +2.47% before and -0.57% after, "not found").
test('a volume is held to a named yardstick, and the plant judged by what it moved', () => {
  const [alone, scene] = volumeChecks({ alone: 592.0, own: 593.9, scene: 592.0, converted: 564.5 }, .01);
  assert.equal(alone.yardstick, 'alone, beside its own surface');
  assert.equal(alone.apart, false);
  assert.ok(Math.abs(alone.ratio - (592.0 / 593.9 - 1)) < 1e-12);
  assert.equal(scene.yardstick, 'in the scene, beside its To SDF mesh');
  assert.equal(scene.apart, true);
  const none = volumeChecks({ alone: undefined, own: 593.9, scene: 0, converted: 564.5 }, .01);
  assert.equal(none.filter(check => check.ratio !== undefined).length, 0, 'no volume, no ratio');
  assert.equal(plantFound(.0270, .0208, .01), false, 'scene 185: moved 0.6 points');
  assert.equal(plantFound(.0247, -.0057, .01), true, 'scene 285: moved 3 points');
  assert.equal(plantFound(0, 0, .01), false, 'not moved');
  assert.equal(plantFound(.001, -.0287, .01), true);
  assert.equal(plantFound(undefined, -.0297, .01), false, 'nothing to judge it by');
});
