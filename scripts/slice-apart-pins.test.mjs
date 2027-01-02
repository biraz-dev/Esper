import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { load } from './load-typescript.mjs';
import { makeScene, meshHash, workerMeshHash, shaderHash, projectText, textHash } from './slice-search-kit.mjs';

// Sliced pieces stay apart (docs/slice-pieces-apart.md): what the rule must leave alone, to the byte. Hashes of the
// meshes (the mesher's and the helper workers'), of what the graphics card is given, and of the saved project's
// text, for 40 random scenes (slice-search-kit.mjs), each three ways:
//   the form before it is sliced;
//   the form sliced, its pieces not marked, as a Slice made before the rule leaves them (they blend, welt and all);
//   one piece alone, its other side hidden (marked or not: a piece alone never meets the rule).
// Taken on the build before the mark and the rule existed, and kept in slice-apart-pins.json. Regenerate with
// UPDATE_SLICE_PINS=1 only for a change that alters these on purpose.
// (The hashes of what the graphics card is given were taken a second time, on that same build: as first taken they
// were of nothing, the kit's shapes having a material the display draws no group for. The test now counts the
// groups it hashes, so that cannot pass unseen again.)
// (The scenes sliced by a Line were pinned a third time on 14 December, on that same build with one change: a Line
// slice's other piece made from the same box, the owner's choice A, which changes those scenes themselves. 66 of
// the 410 hashes moved, all of the 13 scenes a Line sliced, sliced or with a piece alone; no form's hash, and none
// of a Circle's or a Poly's scenes.)
// (And a fourth time on 14 December, on that same build with the cut tools' grouping mended (cut-grouping.test.mjs):
// a Field beside the shapes a cut reaches, bending one of them, now goes into the new group with it. 3 of the hashes
// moved, all of scene 32, the one whose Field bends a shape the Slice groups; no other.)
// (Since 31 December a cut is not bent by what bent the form when it was drawn (sdf-deformation.ts bentBy; what that does is held in
// cut-bent.test.mjs). The note of it is taken off here, as from a cutter put in by hand, which is bent with the form as ever: so these
// go on saying that nothing else has moved. But the length of a cutter goes by the box of the shape as it is bent, not as it stands:
// 2 of the hashes moved for that, both of scene 32, whose saved project says 66.9 where it said 66.3, and whose piece alone has the
// same triangles, their corners at most 0.00002 from where they were. And 3 of that scene's moved once more the same day: before it
// cuts a bent form the Slice now asks that form's own surface whether both sides hold any of it (sdf-slice.ts surfaceReaches), and
// what it asks with takes ids from the scene's numbers, so the ids dealt after it are others. With those dealt apart, all 410 were
// the very same. The same 3 moved again on 1 January, when that question came to ask with other things, and the same proof held. To
// make it: in a copy, give Math.random other numbers while partsOf asks the bent surfaces, and take the pins there: they are those of
// before the question asked at all, to the last one.)
// (Also on 1 January, two rules for the file of a bent or a converted form moved 4 of the 410, each a helper workers' mesh. Scene 32,
// whose Field bends a plain shape and whose form does not fit at its Detail's own step, is sampled at the finest step that fits and no
// longer a whole rung coarser (volume.ts, the search after the spared loop): 265,736 triangles where 202,676, its form, sliced, and one
// piece alone. And loose specks are left out of such a file (rust/src/field.rs `without_specks`): a bead of 24 triangles from scene 32's
// piece alone, every other triangle as it was; and one of 28 from scene 34's, a converted shape's, where the 38 triangles of the form
// in the cells about the bead are made as 42 by the crisp pass, the mesh closed before and after. With the search switched off and the
// specks left in, all 410 were the very same.)
const fixture = new URL('./slice-apart-pins.json', import.meta.url);
const volume = await load('volume'), { instantiateVolumeKernel } = await load('volume-wasi'), { createVolumeKernel } = await load('volume-kernel');
const nano = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));
const SCENES = 40;
// (The groups the display drew, and those it would not, over every shader hash taken.)
const seen = {};

// (No mark: neither the mark itself nor its note of which piece was there, as a scene sliced before either existed.)
const unmarked = objects => { for (const object of objects) { delete object.userData.sliceId; delete object.userData.sliceFirst; } return objects; };
// (Off the cutters alone: on the other side of a form bent from beside it the same note says that it has a copy of that bend.)
const bentAsEver = made => { for (const object of made.objects) if (['subtract', 'intersect'].includes(object.userData.sdf?.operation)) delete object.userData.unbentBy; return made; };
function hashes(scene, objects, project) {
  const guarded = make => { try { return make(); } catch (error) { return `refused: ${String(error.message).slice(0, 60)}`; } };
  return { ...(scene.plain ? { mesh: guarded(() => meshHash(objects)), shader: guarded(() => shaderHash(objects, seen)) } : {}),
    worker: guarded(() => workerMeshHash(volume, nano, objects)), ...(project ? { project: guarded(() => textHash(projectText(objects))) } : {}) };
}
function compute() {
  const pins = {};
  for (let seed = 1; seed <= SCENES; seed++) {
    const form = makeScene(seed, { slices: 0 }), sliced = bentAsEver(makeScene(seed, { after: 'in place' })), alone = bentAsEver(makeScene(seed, { after: 'hidden' }));
    pins[seed] = { made: sliced.made.slice(0, -1).join('; '), form: hashes(form, form.objects, true), sliced: hashes(sliced, unmarked(sliced.objects), true), alone: hashes(alone, alone.objects, false) };
  }
  return pins;
}

test('forms never sliced, forms sliced with no mark, and a piece alone are as they were before sliced pieces stayed apart, to the byte', () => {
  const pins = compute();
  if (process.env.UPDATE_SLICE_PINS === '1' || !existsSync(fixture)) { writeFileSync(fixture, JSON.stringify(pins, null, 1) + '\n'); return; }
  assert.ok(seen.drawn >= 100 && !seen.not, `the shader hashes are of ${seen.drawn} groups the display draws (${seen.not ?? 0} it would not)`);
  const kept = JSON.parse(readFileSync(fixture, 'utf8'));
  assert.ok(new Set(Object.values(kept).flatMap(pin => pin.form.shader ?? [])).size >= 25, 'the pinned shader hashes differ from scene to scene');
  for (const seed of Object.keys(kept)) for (const state of ['form', 'sliced', 'alone']) for (const [what, hash] of Object.entries(kept[seed][state]))
    assert.equal(pins[seed][state][what], hash, `scene ${seed} (${kept[seed].made}), ${state === 'form' ? 'before the Slice' : state === 'sliced' ? 'sliced, not marked' : 'one piece alone'}: ${what}`);
});
