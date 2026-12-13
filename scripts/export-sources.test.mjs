import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { meshStatistics, stlTriangles } from './volume-experiment-fixtures.mjs';

// What Export STL meshes (src/main-files.ts selectionSTL, through meshExportSDFs):
// a hidden shape a shown instance copies is read for that instance, but as
// the display meshes it, on its own, not joined with the shown shapes it
// touches. Uses the compiled kernel: run npm run wasm before focused checks.
const wasm = (await WebAssembly.instantiate(await readFile(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;
const { meshSDFAsync, sdfSeed, isSDF, normalizeSDF } = await load('sdf');
const { sdfAssemblies } = await load('sdf-scope');
const { executeSDFJob } = await load('sdf-job-executor');
const { exportObjects, exportSDFSources, meshExportSDFs } = await load('export-selection');
const { applyObjectVisibility, isObjectHidden } = await load('object-visibility');
const { exportSTL } = await load('stl');

function model(kind, x, parameters = {}) {
  const object = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  object.userData = { kind: `sdf-${kind}`, sdf: { blend: 0, operation: 'union', ...parameters } };
  object.position.x = x; object.updateMatrixWorld(); return object;
}
function instanceOf(source, x) {
  const object = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  object.userData = { kind: 'instance', instanceSourceId: source.uuid };
  object.position.x = x; object.updateMatrixWorld(); return object;
}
// A null (a group), set to Subtract or Intersect with `parameters`.
function group(parameters) {
  const object = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshMatcapMaterial());
  object.userData = { kind: 'null', ...(parameters ? { sdf: parameters } : {}) };
  return object;
}
const under = (parent, ...children) => { for (const child of children) child.userData.parentId = parent.uuid; };
const hide = (objects, ...hidden) => { hidden.forEach(object => { object.userData.hidden = true; }); applyObjectVisibility(objects); };
// The cutters main.ts hands Export (cuttingSDFs): cutters and the shapes of a
// group set to Subtract or Intersect, less the hidden ones.
function cuttersOf(objects) {
  const models = objects.filter(isSDF), held = sdfAssemblies(models, objects);
  return models.filter(mesh => (normalizeSDF(mesh.userData.sdf).operation !== 'union' || held.has(mesh)) && !isObjectHidden(mesh, objects));
}
function statistics(object, geometry) {
  object.updateWorldMatrix(true, false);
  const mesh = new THREE.Mesh(geometry.clone().applyMatrix4(object.matrixWorld), object.material);
  try {
    const bytes = exportSTL([mesh]);
    return meshStatistics(stlTriangles(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)), 0);
  } finally { mesh.geometry.dispose(); }
}
const bytes = geometry => Buffer.from(geometry.getAttribute('position').array.buffer).toString('base64');
// Export's meshing of `objects` with `chosen` selected, counting the mesher's jobs.
async function exported(objects, chosen = [], cutters = cuttersOf(objects)) {
  const jobs = [], runner = { async run(job) { jobs.push(job); return executeSDFJob(wasm, job); } };
  const meshes = exportObjects(chosen, objects), sources = exportSDFSources(meshes, objects, isSDF);
  const constraints = cutters.filter(mesh => !sources.includes(mesh));
  const surfaces = await meshExportSDFs(meshes, sources, constraints, cutters, objects,
    models => meshSDFAsync(models, {}, undefined, runner, false, 'export', 'export', objects));
  return { surfaces, jobs, meshes, sources, constraints };
}
const alone = async (models, objects) => meshSDFAsync(models, {}, undefined, { async run(job) { return executeSDFJob(wasm, job); } }, false, 'export', 'export', objects);
// What main as live meshed for the same export: its sources and the cutters
// that constrain them, in one job.
const onMain = ({ sources, constraints }, objects) => alone([...sources, ...constraints], objects);
// A surface's positions and corners, byte for byte, as a hash (a cutter's surface is empty).
function fingerprint(geometry) {
  const hash = createHash('sha256');
  for (const part of [geometry.getAttribute('position'), geometry.getIndex()]) {
    hash.update(part ? new Uint8Array(part.array.buffer, part.array.byteOffset, part.array.byteLength) : new Uint8Array(0)); hash.update('|');
  }
  return hash.digest('hex');
}
function assertSameSurfaces(got, expected, label) {
  assert.deepEqual([...got.keys()].map(mesh => mesh.uuid).sort(), [...expected.keys()].map(mesh => mesh.uuid).sort(), `${label}: the same shapes meshed`);
  for (const [mesh, geometry] of expected) assert.equal(fingerprint(got.get(mesh)), fingerprint(geometry), `${label}: ${mesh.name || mesh.userData.kind} as on main`);
}

test('a hidden shape an instance copies does not take its share of the shown shape it touches', async () => {
  for (const blend of [0, .3]) {
    // A Vessel and a Handle touching it; the Handle hidden, an instance of it shown at x = -4.
    const vessel = model('sphere', 0, { blend }), handle = model('sphere', 1.2, { blend }), copy = instanceOf(handle, -4);
    const objects = [vessel, handle, copy];
    hide(objects, handle);
    const { surfaces, meshes } = await exported(objects);
    assert.deepEqual(meshes, [vessel, copy], 'the hidden Handle is not exported itself');
    const shown = statistics(vessel, surfaces.get(vessel)), copied = statistics(handle, surfaces.get(handle));
    assert.equal(shown.nonManifoldEdges, 0, `blend ${blend}: the Vessel is whole, as on screen`);
    assert.equal(copied.nonManifoldEdges, 0, `blend ${blend}: the instance copies the whole Handle, as on screen`);
    assert(Math.abs(shown.max[0] - 1) < .02, `blend ${blend}: the Vessel neither cut short nor bulging (${shown.max[0].toFixed(3)})`);
    // The very surface the Vessel has meshed on its own.
    const own = await alone([vessel], objects);
    assert.equal(bytes(surfaces.get(vessel)), bytes(own.get(vessel)));
  }
});

test('a shown shape not selected, brought in by a selected instance, leaves the selected shape it touches whole', async () => {
  const vessel = model('sphere', 0), handle = model('sphere', 1.2), copy = instanceOf(handle, -4);
  const objects = [vessel, handle, copy];
  const { surfaces } = await exported(objects, [vessel, copy]);
  assert.equal(statistics(vessel, surfaces.get(vessel)).nonManifoldEdges, 0);
  assert.equal(statistics(handle, surfaces.get(handle)).nonManifoldEdges, 0);
});

test('the hidden shape is still cut by the cutters shown, as the display cuts it', async () => {
  const vessel = model('sphere', 0), handle = model('sphere', 1.2), copy = instanceOf(handle, -4);
  const cutter = model('cube', 1.9, { operation: 'subtract' });
  const objects = [vessel, handle, copy, cutter];
  hide(objects, handle);
  const { surfaces } = await exported(objects);
  const copied = statistics(handle, surfaces.get(handle));
  assert.equal(copied.nonManifoldEdges, 0);
  assert(copied.max[0] < 2.2 - .05, `the cut Handle stops short of its full 2.2 (${copied.max[0].toFixed(3)})`);
  const whole = statistics(handle, (await alone([handle], objects)).get(handle));
  assert(copied.signedVolume < whole.signedVolume * .95, 'cut, not whole');
});

test('where nothing brought in touches what is shown, the mesher gets the one job it always had', async () => {
  // The Handle hidden well away from the Vessel; and a scene with no instance at all.
  const vessel = model('sphere', 0, { blend: .2 }), handle = model('sphere', 3), copy = instanceOf(handle, -4);
  const cutter = model('cube', .8, { operation: 'subtract' });
  const objects = [vessel, handle, copy, cutter];
  hide(objects, handle);
  const { surfaces, jobs } = await exported(objects);
  assert.equal(jobs.length, 1);
  const together = await alone([vessel, handle, cutter], objects);
  for (const mesh of [vessel, handle]) assert.equal(bytes(surfaces.get(mesh)), bytes(together.get(mesh)));
  const plain = [model('sphere', 0), model('sphere', 1.2)];
  const { jobs: one } = await exported(plain);
  assert.equal(one.length, 1);
});

test('a cutter only a selected instance brings in still cuts the shape exported with it, as on main', async t => {
  const cases = [];
  {
    // A tile with a hole cut beneath it (as the Circle cut puts it), instanced; the tile and its instance selected.
    const tile = model('cube', 0, { width: 2, height: .4, depth: 2 }), hole = model('cylinder', 0, { operation: 'subtract', hardCut: true, height: 2 });
    tile.name = 'Tile'; hole.name = 'Hole'; under(tile, hole);
    const copy = instanceOf(tile, -4), objects = [tile, hole, copy];
    cases.push({ label: 'a tile and its instance', objects, chosen: [tile, copy], shape: tile });
  }
  {
    // A cup group of a body and a hole, instanced; the body and the instance selected.
    const cup = group(), body = model('sphere', 0), hole = model('cube', 1, { operation: 'subtract' });
    body.name = 'Body'; hole.name = 'Hole'; under(cup, body, hole);
    const copy = instanceOf(cup, -4), objects = [cup, body, hole, copy];
    cases.push({ label: 'a cup group', objects, chosen: [body, copy], shape: body });
  }
  {
    // A cutter at the top level, instanced; the Vessel and the cutter's instance selected.
    const vessel = model('sphere', 0), cutter = model('cube', 1, { operation: 'subtract' });
    vessel.name = 'Vessel'; cutter.name = 'Cutter';
    const copy = instanceOf(cutter, -4), objects = [vessel, cutter, copy];
    cases.push({ label: 'a cutter shown', objects, chosen: [vessel, copy], shape: vessel });
  }
  {
    // A group set to Subtract, instanced; the Vessel and the group's instance selected.
    const vessel = model('sphere', 0), cutting = group({ blend: 0, operation: 'subtract' }), bite = model('cube', 1);
    vessel.name = 'Vessel'; bite.name = 'Bite'; under(cutting, bite);
    const copy = instanceOf(cutting, -4), objects = [vessel, cutting, bite, copy];
    cases.push({ label: 'a cutting group', objects, chosen: [vessel, copy], shape: vessel });
  }
  for (const { label, objects, chosen, shape } of cases) await t.test(label, async () => {
    applyObjectVisibility(objects);
    const result = await exported(objects, chosen), before = await onMain(result, objects);
    const now = statistics(shape, result.surfaces.get(shape)), was = statistics(shape, before.get(shape));
    const whole = statistics(shape, (await alone([shape], objects)).get(shape));
    assert(was.signedVolume < whole.signedVolume - .05, `${label}: on main the shape is cut (${was.signedVolume.toFixed(3)} of ${whole.signedVolume.toFixed(3)})`);
    assert(Math.abs(now.signedVolume - was.signedVolume) < 1e-6, `${label}: cut as on main (${now.signedVolume.toFixed(3)}, on main ${was.signedVolume.toFixed(3)})`);
    assertSameSurfaces(result.surfaces, before, label);
    assert.equal(result.jobs.length, 1, `${label}: one job, as on main`);
  });
});

test('a cutter an instance brings in cuts the shown shapes while a hidden shape is meshed apart; a hidden one cuts nothing', async () => {
  // A Vessel with a hidden Handle touching it (meshed apart, for its instance);
  // a cutter on the Vessel's far side, which only its instance brings in.
  for (const hidden of [false, true]) {
    const vessel = model('sphere', 0), handle = model('sphere', 1.2), handleCopy = instanceOf(handle, -4);
    const cutter = model('cube', -1, { operation: 'subtract' }), cutterCopy = instanceOf(cutter, 6);
    const objects = [vessel, handle, handleCopy, cutter, cutterCopy];
    hide(objects, handle, ...hidden ? [cutter] : []);
    const { surfaces, jobs } = await exported(objects, [vessel, handleCopy, cutterCopy]);
    assert.equal(jobs.length, 2, 'the hidden Handle is still meshed apart');
    // The Vessel as the screen shows it: cut by the cutter shown, by no hidden one.
    const shown = statistics(vessel, surfaces.get(vessel));
    assert.equal(shown.nonManifoldEdges, 0, 'the Vessel is whole');
    if (hidden) assert(shown.min[0] < -.98, `a hidden cutter cuts nothing (${shown.min[0].toFixed(3)})`);
    else assert(shown.min[0] > -.9, `the Vessel is cut on its far side, as on screen (${shown.min[0].toFixed(3)})`);
    const own = await alone([vessel, ...hidden ? [] : [cutter]], objects);
    assert.equal(fingerprint(surfaces.get(vessel)), fingerprint(own.get(vessel)), `cutter ${hidden ? 'hidden' : 'shown'}: the Vessel as meshed with ${hidden ? 'no cutter' : 'the cutter'}`);
    assert.equal(statistics(handle, surfaces.get(handle)).nonManifoldEdges, 0, 'the instance copies the whole Handle');
    if (!hidden) assert.equal(fingerprint(surfaces.get(handle)), fingerprint((await alone([handle, cutter], objects)).get(handle)), 'the Handle meshed apart, with the cutter shown');
  }
});

test('a hidden cutter only a selected instance brings in cuts nothing exported, as on screen', async t => {
  const cases = [];
  {
    // A tile whose Circle-cut hole beneath it is hidden, instanced; the tile and its instance selected.
    const tile = model('cube', 0, { width: 2, height: .4, depth: 2 }), hole = model('cylinder', 0, { operation: 'subtract', hardCut: true, height: 2 });
    tile.name = 'Tile'; under(tile, hole);
    const copy = instanceOf(tile, -4), objects = [tile, hole, copy];
    hide(objects, hole);
    cases.push({ label: 'a tile with its hole hidden', objects, chosen: [tile, copy], shape: tile });
  }
  {
    // A hidden cutter at the top level, instanced; the Vessel and the cutter's instance selected.
    const vessel = model('sphere', 0), cutter = model('cube', 1, { operation: 'subtract' });
    vessel.name = 'Vessel';
    const copy = instanceOf(cutter, -4), objects = [vessel, cutter, copy];
    hide(objects, cutter);
    cases.push({ label: 'a hidden cutter', objects, chosen: [vessel, copy], shape: vessel });
  }
  for (const { label, objects, chosen, shape } of cases) await t.test(label, async () => {
    const { surfaces } = await exported(objects, chosen), whole = (await alone([shape], objects)).get(shape);
    const now = statistics(shape, surfaces.get(shape)), uncut = statistics(shape, whole);
    assert(Math.abs(now.signedVolume - uncut.signedVolume) < 1e-6, `${label}: uncut, as on screen (${now.signedVolume.toFixed(3)}, uncut ${uncut.signedVolume.toFixed(3)})`);
    assert.equal(fingerprint(surfaces.get(shape)), fingerprint(whole), `${label}: as meshed on its own`);
  });
});

test('a shown Knob joined beneath the Body, exported with the Body and an instance of both, is meshed with it as on main', async t => {
  // A Body with a child Knob joined to it, both shown, and an instance of the
  // Body (a picked hierarchy): on screen the instance shows them joined.
  const scene = () => {
    const body = model('sphere', 0), knob = model('sphere', .9, { radius: .5 });
    body.name = 'Body'; knob.name = 'Knob'; under(body, knob);
    return { body, knob };
  };
  const cases = [];
  { const { body, knob } = scene(), copy = instanceOf(body, -4); cases.push({ label: 'the Body and its instance', objects: [body, knob, copy], chosen: [body, copy], body, knob }); }
  { const { body, knob } = scene(), copy = instanceOf(body, -4); cases.push({ label: 'the Knob and the instance', objects: [body, knob, copy], chosen: [knob, copy], body, knob }); }
  {
    // An instance of that instance, the first not selected.
    const { body, knob } = scene(), first = instanceOf(body, -4), copy = instanceOf(first, 6);
    cases.push({ label: 'the Body and an instance of its instance', objects: [body, knob, first, copy], chosen: [body, copy], body, knob });
  }
  for (const { label, objects, chosen, body, knob } of cases) await t.test(label, async () => {
    applyObjectVisibility(objects);
    const result = await exported(objects, chosen), before = await onMain(result, objects);
    const copied = map => statistics(body, map.get(body)).signedVolume + statistics(knob, map.get(knob)).signedVolume;
    assert(Math.abs(copied(result.surfaces) - copied(before)) < 1e-6,
      `${label}: the instance copies one joined surface, as on screen and on main (${copied(result.surfaces).toFixed(3)}, on main ${copied(before).toFixed(3)})`);
    assertSameSurfaces(result.surfaces, before, label);
    assert.equal(result.jobs.length, 1, `${label}: one job, as on main`);
  });
  await t.test('a hidden Knob is still meshed apart, as on screen', async () => {
    const { body, knob } = scene(), copy = instanceOf(body, -4), objects = [body, knob, copy];
    hide(objects, knob);
    const { surfaces, jobs } = await exported(objects, [body, copy]);
    assert.equal(jobs.length, 2);
    assert.equal(statistics(body, surfaces.get(body)).nonManifoldEdges, 0, 'the Body is whole, as on screen');
    assert.equal(fingerprint(surfaces.get(body)), fingerprint((await alone([body], objects)).get(body)));
    assert.equal(statistics(knob, surfaces.get(knob)).nonManifoldEdges, 0, 'the instance copies the whole Knob, as on screen');
  });
});
