import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { wasm, sdfJobObjects } from './slice-kit.mjs';
import { makeScene, sdfFormParts } from './slice-search-kit.mjs';
import { load } from './load-typescript.mjs';

// The care along a Slice's cut (rust/src/sdf.rs `triangulate_held`, rust/src/sharp.rs `Options::apart`) belongs to what
// leaves Esper, not to the mesh behind the view. It costs time at every corner of a sliced form, and the view does not
// need it: the display draws a form from its distances, not from that mesh.
//
// A build that leaves Esper is an outgoing build (src/sdf-job.ts `SDFJob.outgoing`, rust/src/sdf.rs `sdf_set_export`):
// Export STL asks for one (src/main-files.ts `selectionSTL`), and so do Mesh Master, the Hollower and Bake SDF, which
// start from what it writes. Every other build (the view, settled or dragged; the Slice of a mesh; Make Panels; Matrix
// and Make blocks) is meshed as it was before the care existed.
//
// Held here, on scenes of the random search (scripts/slice-search-kit.mjs), sliced and left in place and in the other
// states a Slice is left in, every shape plain:
// - The view's builds, settled and dragged, are to the byte the builds of the commit before the care along the cut
//   (their hashes were taken on that build's own kernel and are kept in slice-apart-outgoing-pins.json).
// - An outgoing build is to the byte what every build was while the care was taken by all of them (taken on the
//   commit before this test).
//   (Both were taken again on 14 December for the scenes a Line slices, on those same two builds with one change:
//   a Line slice's other piece made from the same box, the owner's choice A, which changes those scenes themselves.
//   The 21 scenes with a Line slice moved, and no other.)
//   (And again for the cut tools' grouping mended (cut-grouping.test.mjs): a second Slice across both pieces of a
//   first that cut several shapes takes the first's pieces in whole. Scenes 10 and 39 moved, and no other.)
//   (And again, on 15 December, for the outgoing build of scene 5 alone: sharpening there drops fins (two triangles on
//   the same three corners, facing opposite ways) as a converted mesh's export does, rust/src/sharp.rs `drop_fins`.
//   Its build held one, so it was not closed; the new build is the old one less those two triangles, every other
//   triangle the same bits. No other pin moved.)
//   (And again, on 15 December, for the outgoing builds of a form whose only shapes are the pieces of one Slice: such
//   a form is sampled in its own box, as it was before the Slice, not one grown by its Blend for pieces that never
//   blend with each other (src/sdf.ts planGroup; scripts/slice-lattice.test.mjs). The 15 outgoing builds of one-shape
//   scenes with Blend whose pieces stand together moved, and no other: no view or drag build, and none of a scene with
//   more shapes, a third shape, or its pieces far apart.)
// - The flag reaches the mesher by every way a job can take: built at once, built in parts by helpers (each helper has
//   to be told: the care changes the mesher's own triangles, not only their sharpening), and inside the helper
//   workers' job.
const { meshSDF, meshSDFSpread, meshSDFAsync } = await load('sdf');
const { executeSDFJob } = await load('sdf-job-executor');
const { buildLayers } = await load('sdf-layers');
const volume = await load('volume'), { instantiateVolumeKernel } = await load('volume-wasi'), { createVolumeKernel } = await load('volume-kernel');
const kernel = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)), module = new WebAssembly.Module(kernel);
const pins = JSON.parse(readFileSync(new URL('./slice-apart-outgoing-pins.json', import.meta.url), 'utf8'));

const bytes = array => Buffer.from(array.buffer, array.byteOffset, array.byteLength);
// A hash of the meshes of `surfaces` (their triangles' corners and normals, shape by shape).
function hashed(surfaces) {
  const sum = createHash('sha256');
  for (const [mesh, geometry] of [...surfaces].sort((a, b) => a[0].uuid < b[0].uuid ? -1 : 1)) {
    sum.update(mesh.uuid);
    for (const name of ['position', 'normal']) { const attribute = geometry.getAttribute(name); if (attribute) sum.update(bytes(attribute.array)); }
    geometry.dispose();
  }
  return sum.digest('hex');
}
const built = (objects, { coarsening = 1, interactive = false, outgoing = false } = {}) =>
  hashed(meshSDF(wasm, sdfFormParts(objects), { resolution: 1 }, undefined, coarsening, interactive, objects, false, outgoing));
// The pinned scenes: numbers 1 to 40, each sliced and left in place, and in the state its own number gives it.
function* scenes() {
  for (let seed = 1; seed <= 40; seed++) {
    for (const after of ['in place', undefined]) {
      let scene; try { scene = makeScene(seed, { ...(after ? { after } : {}), converted: false, bent: false }); } catch { continue; }
      if (!scene.plain || !scene.slices.length || (!after && scene.after === 'in place')) continue;
      yield [`${seed}, ${scene.after}`, scene];
    }
  }
}
// The buffers of a job, each as a hash.
const digest = buffers => [...buffers].sort((a, b) => a.id < b.id ? -1 : 1)
  .map(buffer => [buffer.id, buffer.vertices.length, createHash('sha256').update(bytes(buffer.vertices)).digest('hex')]);

test('the mesh behind the view of a sliced form is the mesh it was before the care along the cut, settled and dragged', () => {
  const said = []; let count = 0, inPlace = 0;
  for (const [key, scene] of scenes()) {
    const pin = pins[key]; assert.ok(pin, `${key}: no pin`);
    count++; if (scene.after === 'in place') inPlace++;
    if (built(scene.objects) !== pin.view) said.push(`${key} (${pin.made}): the settled view build is not the build before the care`);
    if (built(scene.objects, { coarsening: 2, interactive: true }) !== pin.drag) said.push(`${key} (${pin.made}): the drag build is not the build before the care`);
  }
  assert.deepEqual(said.slice(0, 12), [], `${said.length} builds of ${2 * count}`);
  assert.equal(count, Object.keys(pins).length);
  assert.ok(count >= 50 && inPlace >= 25, `${count} scenes, ${inPlace} in place`);
});

test('what leaves Esper keeps the care: an outgoing build is to the byte what every build was before the view was spared', t => {
  const said = []; let count = 0, cared = 0;
  for (const [key, scene] of scenes()) {
    const pin = pins[key], outgoing = built(scene.objects, { outgoing: true });
    count++; if (pin.outgoing !== pin.view) cared++;
    if (outgoing !== pin.outgoing) said.push(`${key} (${pin.made}): the outgoing build is not the build with the care`);
  }
  assert.deepEqual(said.slice(0, 12), [], `${said.length} builds of ${count}`);
  t.diagnostic(`${count} scenes; in ${cared} of them the care changes the triangles`);
  // (The care is no empty word in these scenes: it changes the triangles of most of them.)
  assert.ok(cared >= CARED, `${cared} scenes where the care changes the triangles`);
});
const CARED = 30;

// The jobs a caller sends, and each call of the mesher's switch while they run.
function recording() {
  const jobs = [], calls = [], watched = { ...wasm, sdf_set_export: enabled => { calls.push(enabled); wasm.sdf_set_export(enabled); } };
  return { jobs, calls, runner: { async run(job) { jobs.push(job); return executeSDFJob(watched, job); } } };
}
const inPlace = seed => makeScene(seed, { after: 'in place', converted: false, bent: false });

test('Export STL asks for an outgoing build and turns the switch off again; no other caller asks', async () => {
  const { objects } = inPlace(1), models = sdfFormParts(objects);
  // As src/main-files.ts selectionSTL calls it (Mesh Master, the Hollower and Bake SDF start from what it writes).
  const exported = recording();
  await meshSDFAsync(models, { resolution: 1 }, undefined, exported.runner, false, 'export', 'export', objects, 0, true);
  assert.equal(exported.jobs[0].outgoing, true);
  assert.deepEqual(exported.calls, [1, 0], 'on for the build, and off again');
  // As the view calls it (src/sdf.ts, the live mesh), settled and dragged.
  for (const interactive of [0, 2]) {
    const view = recording();
    await meshSDFAsync(models, { resolution: 1 }, undefined, view.runner, true, 'live:1', 'preview', objects, interactive);
    assert.equal('outgoing' in view.jobs[0], false); assert.deepEqual(view.calls, []);
  }
  // As the Slice of a mesh and Make Panels call it: at export quality, without Export STL's last argument.
  const inside = recording();
  await meshSDFAsync(models, { resolution: 1 }, undefined, inside.runner, false, 'panels-0', 'export', objects);
  assert.equal('outgoing' in inside.jobs[0], false); assert.deepEqual(inside.calls, []);
  // A job that says so is built so, and one that does not is not: the same triangles as the mesher gives directly.
  const job = exported.jobs[0], { outgoing, ...plain } = job;
  assert.equal(outgoing, true);
  assert.notDeepEqual(digest(executeSDFJob(wasm, job)), digest(executeSDFJob(wasm, plain)), 'the flag changes this scene\'s triangles');
});

test('an outgoing build made in parts by helpers is the build made at once, and each helper has to be told', async () => {
  let scenesSpread = 0, partsBuilt = 0, untoldDiffers = 0;
  for (const seed of [1, 5, 6, 11, 12, 13]) {
    const { objects } = inPlace(seed), models = sdfFormParts(objects);
    const whole = hashed(meshSDF(wasm, models, { resolution: 1 }, undefined, 1, false, objects, false, true));
    // Helpers that build every part in a kernel of their own, as helper workers do, from the request they are sent.
    const helpers = told => ({ count: 3, build: async (request, parts, cells, { join }) => {
      const list = parts(); scenesSpread += told ? 1 : 0; partsBuilt += told ? list.length : 0;
      return join(list.map(part => buildLayers(new WebAssembly.Instance(module).exports, told ? request : { ...request, outgoing: false }, part)));
    } });
    const spread = hashed(await meshSDFSpread(wasm, models, { resolution: 1 }, undefined, 1, false, helpers(true), objects, false, true));
    assert.equal(spread, whole, `scene ${seed}: built in parts`);
    const untold = hashed(await meshSDFSpread(wasm, models, { resolution: 1 }, undefined, 1, false, helpers(false), objects, false, true));
    if (untold !== whole) untoldDiffers++;
    // A view build in parts stays the view build.
    const view = hashed(await meshSDFSpread(wasm, models, { resolution: 1 }, undefined, 1, false, helpers(true), objects, false, false));
    assert.equal(view, pins[`${seed}, in place`].view, `scene ${seed}: the view build in parts`);
  }
  assert.ok(scenesSpread >= 12 && partsBuilt >= 2 * scenesSpread, `${scenesSpread} builds spread, ${partsBuilt} parts`);
  assert.ok(untoldDiffers >= 1, 'in no scene did a helper that was not told make other triangles');
});

test('in the helper workers\' job a plain form takes the flag from the job', async () => {
  const nano = createVolumeKernel(await instantiateVolumeKernel(kernel));
  const { objects } = inPlace(1), models = sdfFormParts(objects);
  const job = { objects: sdfJobObjects(models, objects), quality: 'export', settings: { resolution: 1, decimation: 0 }, indexed: false };
  const told = digest(volume.executeVolumeJob(wasm, nano, { ...job, outgoing: true })), untold = digest(volume.executeVolumeJob(wasm, nano, job));
  assert.deepEqual(told, digest(executeSDFJob(wasm, { ...job, outgoing: true })));
  assert.deepEqual(untold, digest(executeSDFJob(wasm, job)));
  assert.notDeepEqual(told, untold);
});
