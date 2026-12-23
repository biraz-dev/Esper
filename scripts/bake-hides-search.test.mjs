import test from 'node:test';
import assert from 'node:assert/strict';
import { makeScene } from './slice-search-kit.mjs';
import { withDescendants, isSDF, normalizeSDF } from './slice-kit.mjs';
import { bakery } from './bake-kit.mjs';
import { load } from './load-typescript.mjs';

// What Bake SDF hides is what it bakes (the review of 19 December: a shape with another beneath it was baked alone, and
// the one beneath it hidden with it, so lost from the form). Over the random search's scenes with a shape of the form
// put beneath another (slice-search-kit.mjs makeScene, 'nested'), sliced and left in each of the ways the search leaves
// them: for every shown shape and every group or piece selected alone, each shown shape that adds to the form and that
// the bake would hide with its form must be among what it bakes. Nothing is meshed: what a bake stands for is worked out
// before (main-bake.ts bakeSubject). Before the cure, 581 of 2,620 selections over scenes 1 to 400 hid 619 shapes they
// did not bake.
const { isObjectVisible } = await load('object-visibility');
const { sdfAssemblies } = await load('sdf-scope');

const [from, to] = (process.env.BAKE_SEARCH ?? '1-400').split('-').map(Number);
test(`Bake SDF hides only what it bakes: scenes ${from} to ${to} of the random search, a shape beneath another`, () => {
  const tally = { scenes: 0, selections: 0, 'with something beneath': 0 }, faults = [];
  for (let seed = from; seed <= to; seed++) {
    const scene = makeScene(seed, { before: 'nested' }), { objects } = scene;
    if (!scene.slices.length) continue;
    tally.scenes++;
    const cutting = sdfAssemblies(objects.filter(isSDF), objects);
    const adds = mesh => isSDF(mesh) && normalizeSDF(mesh.userData.sdf).operation === 'union' && !cutting.has(mesh);
    for (const chosen of objects.filter(object => isObjectVisible(object, objects) && (adds(object) || object.userData.kind === 'null'))) {
      const subject = bakery(objects).subject([chosen]), baked = new Set(subject.sources);
      tally.selections++;
      if (withDescendants([chosen], objects).length > 1) tally['with something beneath']++;
      const lost = withDescendants(subject.form, objects).filter(mesh => adds(mesh) && isObjectVisible(mesh, objects) && !baked.has(mesh));
      if (lost.length) faults.push(`scene ${seed} (${scene.made.join('; ')}), ${chosen.name} baked: hides ${lost.map(mesh => mesh.name).join(', ')}`);
    }
  }
  assert.deepEqual(faults.slice(0, 6), [], `${faults.length} selections hide a shape they do not bake`);
  if (process.env.BAKE_SEARCH) return;
  // (The usual run is broad enough to mean something.)
  assert.ok(tally.scenes >= 350 && tally.selections >= 2000 && tally['with something beneath'] >= 1000, JSON.stringify(tally));
});
