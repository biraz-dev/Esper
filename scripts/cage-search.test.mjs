import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import * as THREE from 'three';
import { elevenCages, labScripts } from './cage-grids.mjs';
import { censusPoses } from './cage-poses.mjs';
import { foldOf, levelFor, plantedSmall, searchScenes } from './cage-search-kit.mjs';

// The random search for Cages (scripts/cage-search.mjs, run by hand) as scripts/cage-search-kit.mjs makes its scenes:
// its stage 1 scenes as they were, the census's poses as they were, the level each scene is made at, and the fault it
// plants to show that it finds one.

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

// The planted fault: the stored grid made 1% small about its middle, its step with it, nothing else.
// Seen failing: on a fault that shrinks the grid about nothing (its first node times 0.99: the middle moves), and on
// one that leaves the step the export takes as it was.
test('the planted fault makes a Cage\'s grid 1% small about its own middle', () => {
  const grid = new Uint8Array(160), view = new DataView(grid.buffer);
  [40, 50, 60].forEach((nodes, axis) => view.setInt32(8 + 4 * axis, nodes, true));
  [3, -7, 120].forEach((first, axis) => view.setFloat64(32 + 8 * axis, first, true));
  view.setFloat64(56, .25, true);
  const built = { grid, voxel: .25, triangles: new Float32Array(9) }, small = plantedSmall(built);
  const read = bytes => {
    const at = new DataView(bytes.buffer, bytes.byteOffset), step = at.getFloat64(56, true);
    return [0, 1, 2].map(axis => { const first = at.getFloat64(32 + 8 * axis, true), nodes = at.getInt32(8 + 4 * axis, true); return { first, middle: first + (nodes - 1) * step / 2, span: (nodes - 1) * step }; });
  };
  const before = read(grid), after = read(small.grid);
  const off = before.map((axis, i) => Math.max(Math.abs(after[i].middle - axis.middle), Math.abs(after[i].span / axis.span - .99)));
  assert.ok(Math.max(...off) < 1e-12, `the grid is not 1% small about its middle: ${off}`);
  assert.equal(small.voxel, .25 * .99);
  assert.equal(new DataView(grid.buffer).getFloat64(56, true), .25, 'the Cage\'s own grid is left as it was');
  assert.equal(small.triangles, built.triangles);
});
