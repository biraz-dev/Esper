import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { wasm, sdfJobObjects, volumeFieldAt, instantiateVolumeKernel, createVolumeKernel } from './slice-kit.mjs';
import { makeScene, parts, rng, meaning, sdfFieldAt, sdfSolidBounds } from './slice-search-kit.mjs';

// Sliced pieces stay apart (docs/slice-pieces-apart.md, "How it will be proved", 1): the meaning of a scene's field
// is written once more in plain arithmetic (meaning() in slice-search-kit.mjs), from the Scene list alone and each
// shape's own distance, and every evaluator is compared with it bit for bit: the mesher's field, and the helper
// workers' (which works the same shapes out from the copies and paths a job carries to a worker). Forms that hold a
// converted or bent shape are worked out by the helper workers' own arithmetic, in double precision, which no test
// here can follow bit for bit: they are held to what a Slice must keep (slice-apart-search.test.mjs) and to
// rust/src/field.rs's own test of the join.
const nano = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));

/** `count` random places in and round a scene's form, by the scene's own number. */
export function samples(scene, models, count = 600) {
  const random = rng(scene.seed * 7919), box = sdfSolidBounds(models).expandByScalar(.3), points = new Float32Array(3 * count);
  for (let i = 0; i < points.length; i += 3) for (let axis = 0; axis < 3; axis++)
    points[i + axis] = box.min.getComponent(axis) + random() * (box.max.getComponent(axis) - box.min.getComponent(axis));
  return points;
}
/** How many of two fields' values differ in any bit (0 and -0 apart too). */
export function differing(a, b) {
  const left = new Uint32Array(a.buffer, a.byteOffset, a.length), right = new Uint32Array(b.buffer, b.byteOffset, b.length);
  let count = 0;
  for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) count++;
  return count;
}

test('with no piece marked, the meaning in plain arithmetic is the mesher\'s field bit for bit: 240 random scenes, sliced and not', () => {
  let scenes = 0, compared = 0;
  for (let seed = 1; seed <= 280; seed++) {
    const scene = makeScene(seed);
    // (The mesher's field does not read converted or bent shapes.)
    if (!scene.plain) continue;
    for (const object of scene.objects) delete object.userData.sliceId;
    const models = parts(scene), points = samples(scene, models);
    const field = sdfFieldAt(wasm, models, scene.objects)(points), expected = meaning(scene.objects, models, points);
    assert.equal(differing(field, expected), 0, `scene ${seed} (${scene.made.join('; ')})`);
    scenes++; compared += field.length;
  }
  assert(scenes >= 240 && compared >= 144000, `${scenes} scenes, ${compared} samples`);
});

test('with pieces marked, the meaning (pieces of one Slice joined with no blend) is the mesher\'s field and the helper workers\' bit for bit: 330 random scenes, sliced and then moved, sliced again, grouped, copied, hollowed', () => {
  let scenes = 0, compared = 0, changed = 0, moved = 0;
  const kinds = new Set();
  for (let seed = 1; seed <= 400; seed++) {
    const scene = makeScene(seed);
    if (!scene.plain) continue;
    const models = parts(scene), points = samples(scene, models), said = `scene ${seed} (${scene.made.join('; ')})`;
    const expected = meaning(scene.objects, models, points);
    assert.equal(differing(sdfFieldAt(wasm, models, scene.objects)(points), expected), 0, `the mesher's field, ${said}`);
    const job = { objects: sdfJobObjects(models, scene.objects), quality: 'export', settings: { resolution: 1, decimation: 0 } };
    assert.equal(differing(volumeFieldAt(wasm, nano, job, points, 0), expected), 0, `the helper workers' field, ${said}`);
    scenes++; compared += expected.length;
    // (Where the marks make a difference at all: against the same scene worked out as before the rule.)
    const before = differing(meaning(scene.objects, models, points, { marks: false }), expected);
    if (before) { changed++; moved += before; kinds.add(scene.after); }
  }
  assert(scenes >= 330 && compared >= 198000, `${scenes} scenes, ${compared} samples`);
  assert(changed >= 200 && moved >= 50000, `the marks changed ${moved} samples in ${changed} scenes`);
  // Every state in which pieces of one Slice share a form came up.
  for (const kind of ['in place', 'a hair', 'third shape', 'sliced again: one piece', 'sliced again: across both', 'Shell round both', 'soft cutter across', 'grouped alone', 'copied', 'sliced again, the first piece hidden'])
    assert(kinds.has(kind), `no scene "${kind}" in which the marks count`);
});
