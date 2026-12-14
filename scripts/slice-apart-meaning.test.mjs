import test from 'node:test';
import assert from 'node:assert/strict';
import { wasm } from './slice-kit.mjs';
import { makeScene, parts, rng, meaning, sdfFieldAt, sdfSolidBounds } from './slice-search-kit.mjs';

// Sliced pieces stay apart (docs/slice-pieces-apart.md, "How it will be proved", 1): the meaning of a scene's field
// is written once more in plain arithmetic (meaning() in slice-search-kit.mjs), from the Scene list alone and each
// shape's own distance, and every evaluator is compared with it bit for bit.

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
